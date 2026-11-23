# p0-tools Specification

## Purpose
TBD - created by archiving change add-p0-extension-bridge. Update Purpose after archive.
## Requirements
### Requirement: tabs 管理工具
`tabs_context` SHALL 返回 mie 管理的 tab 列表 (tabId, url, title, active), 其中 MUST 包含 managed tab 内页面弹出并已自动进组的 tab; `tabs_create` SHALL 新建 tab (可选 url, 默认不抢焦点) 并返回其 tabId; profile 没有任何窗口 (如以 `--no-startup-window` 启动) 时, SHALL 以 `chrome.windows.create({ focused: false })` 新建窗口承载该 tab; `tabs_close` SHALL 关闭指定 tabId (支持批量). 操作不存在的 tabId SHALL 返回 error code `TAB_GONE`; tabs_close 批量中部分 tabId 不在当前 profile 时 SHALL 关闭其余存在的 tab 并以 `missingTabIds` 列出缺失项, 全部缺失才返回 `TAB_GONE`, 错误信息 SHALL 提示可能已关闭或属于其他 profile.

#### Scenario: 创建并列出
- **WHEN** 调用 tabs_create 后调用 tabs_context
- **THEN** 新 tab 出现在列表中且 tabId 一致

#### Scenario: 创建时的导航等待说明
- **WHEN** tabs_create 传入 URL
- **THEN** 未启用 captureNetwork/captureConsole 时 SHALL 仅等待创建和管理登记完成, 不保证导航或 load 完成; 启用任一 capture 时 SHALL 先装观测再导航并等待 load.  工具说明 MUST 明确区分两条路径, 并提示业务就绪仍需等待目标元素或状态

#### Scenario: 无窗口时创建
- **WHEN** profile 没有任何窗口时调用 tabs_create
- **THEN** 新建一个未聚焦窗口, 新 tab 位于其中并加入 managed 组

#### Scenario: 弹出页被列出
- **WHEN** managed tab 内页面执行 window.open 后调用 tabs_context
- **THEN** 列表中同时包含 opener tab 与弹出 tab

#### Scenario: 关闭不存在的 tab
- **WHEN** tabs_close 传入已关闭的 tabId
- **THEN** 返回 error code TAB_GONE

#### Scenario: 批量关闭混入其他 profile 的 tab
- **WHEN** tabs_close 同时传入当前 profile 的 tab 与其他 profile 的 tab
- **THEN** 当前 profile 的 tab 被关闭, 结果 closedTabIds 与 missingTabIds 分别列出两类 tabId

### Requirement: 本机 tab 生命周期诊断

系统 SHALL 默认在当前 profile 的本机 storage.local 保留有界生命周期元数据, 最多 200 条、7 天, 包含 worker 身份与时间, 受管 tab/group/window 状态及实际移除、debugger 附着/断开、MIE 关闭请求/结果和保留页创建.  MUST NOT 保存 URL、页面/分组标题、正文、凭据或任意错误载荷.  相同状态快照 SHALL 去重, 未跟踪的普通用户 tab 移除不采集.  扩展重启后日志可读取, 诊断失败 MUST NOT 阻止原有关闭操作.

#### Scenario: 读取本 profile 日志
- **WHEN** tabs_context 使用 includeClosed=true 且 mineOnly=false 或省略
- **THEN** SHALL 额外返回 lifecycleDiagnostics 的最近 50 条元数据、retention/capacity、pendingWrite/storageError/storageStatus, 不把未写入或存储失败宣称为已保存; mineOnly=true 不返回 profile 级日志

#### Scenario: 区分关闭请求与实际移除
- **WHEN** MIE 请求关闭, 或 Chrome 真正移除已跟踪 tab/group/window
- **THEN** SHALL 分别记录请求/调用结果和原生移除事件; 没有移除事件不代表已关闭.  工具说明 MUST 明确无法观察原生标签栏点击后未关闭的动作, 不将无事件推断为用户未操作

### Requirement: navigate 与等待语义
`navigate` SHALL 支持 `{tabId, url, waitUntil}`, `waitUntil` 取值 `load` | `domcontentloaded`, 默认 `load`; 工具 SHALL 等到对应事件后才返回, 并在返回中包含最终 url 与页面 title. 等待器 SHALL 自带兜底定时器, 时长与该请求的超时预算对齐 (帧携带的 timeout_ms, 未携带时用 30000ms): 目标事件在预算内未到达时, MUST 返回错误响应并在所有出口路径 (成功/失败/兜底超时) 清理自身注册的全部事件监听器, MUST NOT 留下驻留监听器.

#### Scenario: 默认等待 load
- **WHEN** navigate 到一个正常页面且未指定 waitUntil
- **THEN** 返回时页面已触发 load, 响应含最终 url 和 title

#### Scenario: domcontentloaded 提前返回
- **WHEN** navigate 指定 waitUntil=domcontentloaded 到一个有慢资源的页面
- **THEN** 在 DOM 就绪后即返回, 不等慢资源

#### Scenario: 等待事件不可达时不泄漏
- **WHEN** navigate 的目标事件永不触发 (如导航被页面取消), 反复发起多次
- **THEN** 每次都在超时预算内收到错误响应 (而非依赖 bridge 的 TIMEOUT 兜底), 且 extension 侧注册的等待监听器数量不随次数累积

### Requirement: computer 工具
`computer` 的输入 SHALL 为扁平对象 (`tabId` + `action` 枚举 + 各 action 的可选字段), 按 action 校验必填字段; SHALL 支持 action: `screenshot` (返回 base64 图片与视口尺寸, 截取的是**当前滚动位置**的可见视口), `click` (按 coordinate 或 backendNodeId, 派发真实鼠标事件序列), `type` (Input.insertText 输入文本), `key` (按键/组合键), `scroll` (方向 + 距离), `wait` (毫秒, 上限 10000). click 响应 MUST 包含命中探测结果.

以上原格式和原生引用语义适用于省略 frameId 的调用.  scoped read_page/find SHALL 增加 Frame 前缀并返回签发数字引用, scoped form_input SHALL 增加 Frame 前缀, 后续操作必须携带同 frameId.  可选 frameId SHALL 按 frame-element-actions 规格选择当前 frame 并验证引用归属, 长度 1..256, 省略保持原行为.  computer 的 frameId 仅支持 backendNodeId click.

#### Scenario: 坐标点击
- **WHEN** computer click 传入页面内按钮中心坐标
- **THEN** 按钮的 click handler 被触发, 响应含命中元素描述

#### Scenario: 命中属性的输出边界
- **WHEN** 主文档或 frame 点击命中元素的属性含 data URL、超长字符串或大量属性
- **THEN** hit.attributes SHALL 保持名称/值交替数组, 过滤任意大小写的 value 属性; data URL SHALL 仅给 MIME 和原始 UTF-16 长度摘要, 不返回 payload.  普通值最多 512 个 UTF-16 code units, 超限标明原长度; 名称超过 128 或超过 32 项/attributes JSON 4096 字符预算的属性 SHALL 省略.  存在摘要、截断或预算省略时 SHALL 标记 attributesTruncated=true, 预算省略时 SHALL 给 attributesOmitted 数量.  保留命中引用、nodeName、obscured 和真实点击语义, 不把此规则宣称为任意属性的通用凭据脱敏

#### Scenario: 多行节点点击
- **WHEN** 按 backendNodeId 点击可见的多行 inline 链接, 其整体包围盒中心位于行间隙
- **THEN** 系统 SHALL 从真实内容片段选择中心位于当前视口内的点击点, 不以行间隙作为节点中心, 保留真实鼠标事件和命中结果; 无可用片段中心时明确失败

#### Scenario: 输入文本
- **WHEN** 对聚焦的 input 执行 computer type "hello"
- **THEN** input 的 value 变为 "hello" 且 input 事件被触发

#### Scenario: 单次调用内保持按键
- **WHEN** 对 `computer` 的 `key` 动作传入整数 `holdMs` (0 至 1000)
- **THEN** 同一次调用 SHALL 发送一次 keyDown, 等待指定毫秒数, 再向同一标签发送一次 keyUp.  缺省为 0, 其它动作 MUST 拒绝 `holdMs`.  发出按下命令后即使出错仍尝试释放, 释放失败 MUST 明确报错.  同一标签的重叠按键调用 MUST 拒绝.

#### Scenario: 截图返回视口
- **WHEN** 执行 computer screenshot
- **THEN** 返回 base64 图片, 尺寸与 CSS 视口一致

#### Scenario: 滚动后截图对应可见区域
- **WHEN** 页面向下滚动 800px 后执行 computer screenshot
- **THEN** 图片内容为滚动后的可见视口 (clip 原点为当前 scrollX/scrollY), 不出现已滚出屏幕的空白区域

#### Scenario: 缺少 action 必填字段
- **WHEN** computer 以 action=type 调用但未提供 text
- **THEN** 输入校验失败, 错误指向 text 字段

### Requirement: read_page 页面表示
`read_page` SHALL 基于 `Accessibility.getFullAXTree` 输出文本化页面结构: 按 AX 树的父子关系以文档顺序深度优先输出, 每层缩进两个空格; 每个可交互或有名称的节点一行, 含 role, name, `[ref_<backendNodeId>]` 引用与关键属性; 文本与最近有名祖先的 name 重复的 StaticText 节点 SHALL 省略; 输出 MUST 包含视口尺寸; 超长时 MUST 截断并注明. 返回的 ref SHALL 可直接用于 computer click 的 backendNodeId 参数.

以上原格式和原生引用语义适用于省略 frameId 的调用.  scoped read_page/find SHALL 增加 Frame 前缀并返回签发数字引用, scoped form_input SHALL 增加 Frame 前缀, 后续操作必须携带同 frameId.  可选 frameId SHALL 按 frame-element-actions 规格选择当前 frame 并验证引用归属, 长度 1..256, 省略保持原行为.  computer 的 frameId 仅支持 backendNodeId click.

#### Scenario: 读取并点击
- **WHEN** read_page 返回某按钮的 ref 后, 以该 ref 作为 backendNodeId 调用 computer click
- **THEN** 点击命中该按钮

#### Scenario: 输出含视口
- **WHEN** 调用 read_page
- **THEN** 输出末尾含 "Viewport: <宽>x<高>"

#### Scenario: 层级与去重
- **WHEN** 页面含一个 link "Learn more", 其子节点为同文本的 StaticText
- **THEN** 输出中 link 行相对其父节点缩进, 且不出现重复的 StaticText "Learn more" 行
