# extension-runtime Specification

## Purpose
TBD - created by archiving change add-p0-extension-bridge. Update Purpose after archive.
## Requirements
### Requirement: 稳定 extension ID
extension 的 manifest.json SHALL 包含固定 `key` 字段, 使 unpacked 加载时 extension ID 在任何机器/路径下都相同, 供 native messaging manifest 的 allowed_origins 预先绑定.

#### Scenario: ID 跨路径稳定
- **WHEN** 同一构建产物从两个不同目录以 unpacked 方式加载
- **THEN** chrome://extensions 显示的 extension ID 相同

### Requirement: native messaging 连接与保活
extension SHALL 通过 `chrome.runtime.connectNative` 连接 bridge (host 名 `im.mie.bridge`), 并周期性 (≤20s) 发送 heartbeat 帧兼作 MV3 service worker 保活; bridge 在看门狗持续正常调度时 60s 未收到 heartbeat SHALL 自行退出由 Chrome 重新拉起, 且该退出 MUST 使进程真正终止 — 打开的 stdin 句柄或其他已 ref 的资源 MUST NOT 阻止事件循环结束.  看门狗自身因睡眠或进程暂停导致检查间隔超过预期间隔的两倍, 或系统时钟回拨时, SHALL 从恢复检查时重新给予完整的 60s 心跳窗口, MUST NOT 在扩展恢复发送前仅因暂停期间经过的时间立即退出.  连接断开后 extension MUST 自动重连, 重连间隔 SHALL 采用指数退避 (首次 250ms, 逐次翻倍, 封顶 30s), 重连成功后退避计时 MUST 重置.

#### Scenario: 链路自愈
- **WHEN** bridge 进程被 kill
- **THEN** Chrome 在 extension 下一次 connectNative 时重新拉起 bridge, 链路在 30s 内恢复可用

#### Scenario: 持续故障不产生重连风暴
- **WHEN** bridge 启动即失败 (如 socket 被另一实例持有) 持续 1 分钟
- **THEN** extension 的重连尝试频率随退避递减 (不再固定 4 次/秒), 期间尝试次数有上界 (指数退避推算), 故障消除后链路仍能恢复

#### Scenario: 看门狗超时真正退出
- **WHEN** bridge 60s 未收到 heartbeat 但 Chrome 侧 stdin 管道仍保持打开 (SW 挂起而非死亡)
- **THEN** bridge 进程在看门狗触发后实际终止 (进程消失), 不残留已删 socket 的僵尸进程

#### Scenario: 睡眠恢复后接收心跳
- **WHEN** 系统睡眠或 bridge 进程暂停使看门狗检查出现长间隔, 随后恢复并收到心跳
- **THEN** bridge MUST 保持原进程和 native 链路, 不得抢在排队的心跳被读取前判定超时退出

#### Scenario: 恢复后心跳仍然缺失
- **WHEN** 看门狗在长暂停或时钟回拨后恢复正常调度, 且此后完整 60s 内仍未收到 heartbeat
- **THEN** bridge MUST 真正退出, 保留原有的失联自愈行为

### Requirement: chrome.debugger attach 管理
extension SHALL 按 tab 管理 chrome.debugger attach: 并发请求同一冷 tab 时 MUST 去重为一次 attach (in-flight promise 复用); attach 后 MUST 启用 `Emulation.setFocusEmulationEnabled` 以保证隐藏 tab 的合成输入不被丢弃; 用户手动取消调试横条时 MUST 清理内部状态并允许后续重新 attach.  MCP tool 路径与 CDP 透传通道 MUST 共享同一 attach 状态: 任一方已 attach 的 tab, 另一方使用时不得再次 attach; 任一方触发的 detach MUST 对两方同时可见.

#### Scenario: 并发 attach 去重
- **WHEN** 两个 tool 请求同时到达同一个未 attach 的 tab
- **THEN** 只发生一次 chrome.debugger.attach, 两个请求都成功执行

#### Scenario: 后台 tab 输入有效
- **WHEN** 对一个非激活 (隐藏) tab 派发 click
- **THEN** 页面收到并处理该点击事件

#### Scenario: 两条北向线共享 attach
- **WHEN** MCP client 已对某 tab 执行过 read_page (已 attach), 随后 relay 对同一 tab 发 chrome.debugger.attach
- **THEN** 不发生第二次 chrome.debugger.attach 调用, 命令直接成功

### Requirement: CDP 感知与 backendNodeId 引用
extension SHALL 通过 CDP `Accessibility.getFullAXTree` 构建页面表示, 元素引用 SHALL 统一使用 CDP backendNodeId; 按 backendNodeId 定位元素执行操作时 SHALL 先 `DOM.scrollIntoViewIfNeeded` 再取几何中心, 派发前 MUST 做命中探测 (该坐标实际命中节点), 被遮挡时 MUST 如实报告而不静默穿透. 命中节点为目标自身、目标的 DOM 后代、或目标的 user-agent shadow 树内部节点时, MUST 判定为未遮挡 (obscured=false).

#### Scenario: 元素被遮挡
- **WHEN** 按 backendNodeId 点击一个被 overlay 覆盖的按钮
- **THEN** 响应中明确报告命中的是 overlay 而非目标元素, 点击仍按真实坐标派发 (不穿透)

#### Scenario: UA shadow 内部命中不算遮挡
- **WHEN** 按 backendNodeId 点击一个 `<input>` 表单控件, 命中探测返回的节点位于该控件的 user-agent shadow 树内部
- **THEN** 响应报告 obscured=false

#### Scenario: 主页面滚动后点击
- **WHEN** 主页面已水平或垂直滚动, 使用 backendNodeId 或截图中的视口 CSS 坐标点击可见元素
- **THEN** 命中检测 SHALL 使用视口坐标加当前滚动偏移后的文档坐标, 鼠标事件 SHALL 保持视口 CSS 坐标, 不重复应用 DPR 或滚动偏移

### Requirement: DPR 修正截图
截图 SHALL 通过 `Page.captureScreenshot` 并以 `clip.scale = 1/devicePixelRatio` 修正, 保证输出图片像素与 CSS 像素一致 (即与输入坐标空间一致).

#### Scenario: 高 DPR 屏截图
- **WHEN** 在 devicePixelRatio=2 的环境截图 1280x800 视口
- **THEN** 输出图片尺寸为 1280x800

### Requirement: CDP 透传通道
extension SHALL 在 native 链路上提供 CDP 透传通道, 命令集镜像 chrome.* API: `chrome.debugger.attach` (target)、`chrome.debugger.detach` (target)、`chrome.debugger.sendCommand` (target 含可选 sessionId, method, params)、`chrome.tabs.create` (createProperties)、`chrome.tabs.remove` (tabIds).  `chrome.debugger.attach` MUST 复用 `DebuggerManager.ensureAttached` (含并发去重与 focus emulation), `chrome.tabs.create` MUST 复用 tabs_create 的建 tab 与进组逻辑.  extension SHALL 向 bridge 上报四类事件: `chrome.debugger.onEvent` (source 含 tabId 与可选 sessionId, method, params)、`chrome.debugger.onDetach` (source, reason)、`chrome.tabs.onCreated` (仅 managed 组内 tab)、`chrome.tabs.onRemoved` (仅曾属 managed 组的 tab).  chrome API 抛出的错误 MUST 以 message 原文回给 bridge.

#### Scenario: 命令透传
- **WHEN** bridge 发送 cdp_command `chrome.debugger.sendCommand` (tabId, "Runtime.evaluate", {expression:"1+1", returnByValue:true})
- **THEN** extension 返回 cdp_result, payload 为 `{result:{type:"number", value:2}}`

#### Scenario: 子 session 路由
- **WHEN** bridge 发送 sendCommand 且 target 带 sessionId
- **THEN** extension 调用 `chrome.debugger.sendCommand({tabId, sessionId}, ...)` 而非丢弃 sessionId

#### Scenario: chrome 错误原文回传
- **WHEN** sendCommand 的目标 tab 已不存在
- **THEN** cdp_result 携带 error, message 为 chrome.runtime.lastError 的原文

### Requirement: 事件门控
extension MUST 只在 bridge 声明 relay 有活跃 client (`relay_state {connected:true}`) 期间向 native 链路转发 `chrome.debugger.onEvent`; 收到 `connected:false` 或 native 链路重连后 MUST 停止转发, 直到再次收到 `connected:true`.  `chrome.debugger.onDetach` 与 tabs 事件不受门控 (bridge 需要它们维护模型).  MCP tool 自身的 CDP 使用 (navigate 等待器等) MUST 不受门控影响.

#### Scenario: 无 client 不推事件
- **WHEN** 没有 playwright 连接时, MCP client 执行 navigate 触发大量 Page/Network 事件
- **THEN** native 链路上不出现 cdp_event `chrome.debugger.onEvent` 帧

#### Scenario: client 断开即停
- **WHEN** playwright 断开, bridge 发送 `relay_state {connected:false}`
- **THEN** 此后页面产生的 CDP 事件不再进入 native 链路

### Requirement: managed 组 popup 跟踪
extension SHALL 监听两路弹窗信号: `chrome.webNavigation.onCreatedNavigationTarget` (以 `sourceTabId` 为源 tab, 主信号, manifest MUST 声明 `webNavigation` 权限) 与 `chrome.tabs.onCreated` (以 `openerTabId` 为源 tab, 补充信号).  任一信号的源 tab 属于 managed 集合且新 tab 尚未在集合中时, MUST 依次把它加入 "mie managed" tab group (复用 tabs_create 的进组逻辑, 对已在组内的 tab 幂等), 加入 managed 集合, 并触发与 tabs_create 相同的 managed-tab-created 通知 (进而向 bridge 上报 `chrome.tabs.onCreated` cdp_event); 两路信号对同一 tab MUST 只处理一次.  源 tab 不属于 managed 集合的新 tab MUST 不做任何处理.  该跟踪 MUST 在源 tab 为后台 (非激活) tab 时同样生效.  进组失败时 extension MUST 上报错误并放弃跟踪该 tab, MUST NOT 关闭它.

#### Scenario: window.open 弹出页进组
- **WHEN** 后台 (非激活) managed tab 内页面执行 `window.open(url)`, Chrome 触发 onCreatedNavigationTarget 且 sourceTabId 为该 managed tab (此时 tabs.onCreated 的 openerTabId 可能指向其他 active tab)
- **THEN** 新 tab 被加入 "mie managed" 组并进入 managed 集合, bridge 收到恰好一条 `chrome.tabs.onCreated` cdp_event

#### Scenario: 后台空白 popup 无后续导航
- **WHEN** 后台 managed tab 执行 `window.open()` 或 `window.open("about:blank")`, 新页保持 about:blank 或通过 `document.write` 写入内容, Chrome 提供 sourceTabId 为该 managed tab 的 onCreatedNavigationTarget
- **THEN** extension MUST 依照来源事件自动进组并通知创建, 不依赖 popup 后续导航或切换源 tab 到前台; 即使 tabs.onCreated.openerTabId 指向组外 active tab, 行为仍相同

#### Scenario: target=_blank 链接弹出页进组
- **WHEN** 后台 managed tab 内通过 CDP 点击 `<a target="_blank">` 链接
- **THEN** 行为与 window.open 场景一致

#### Scenario: 前台 tab 仅 openerTabId 命中
- **WHEN** 只有 tabs.onCreated 到达且 openerTabId 属于 managed 集合 (未收到 onCreatedNavigationTarget)
- **THEN** 新 tab 同样进组、进集合并上报一条 cdp_event

#### Scenario: 两路信号同一 tab 只处理一次
- **WHEN** onCreatedNavigationTarget 与 tabs.onCreated 先后对同一 tabId 命中
- **THEN** 只发生一次进组与一次 cdp_event

#### Scenario: 非 managed opener 不跟踪
- **WHEN** 用户在自己的普通 tab 里打开新 tab (sourceTabId 与 openerTabId 都不在 managed 集合) 或手动新建 tab (两路信号均无源 tab)
- **THEN** 该 tab 不进组, 不进集合, 不上报 cdp_event

#### Scenario: 进组失败不关 tab
- **WHEN** 对弹出 tab 调用 chrome.tabs.group 抛错
- **THEN** 错误被上报, 该 tab 不进集合且保持打开, 后续 tabs_context 不列出它

### Requirement: managed 集合恢复与分组同步
extension SHALL 在 service worker 启动时从当前名为 "mie managed" 的 Chrome tab group 恢复 managed 集合, popup 跟踪 MUST 等待首次恢复完成, 不依赖客户端先调用 `tabs_context`.  发现失败 MUST 显式报告并允许后续操作重试, 不把失败的空集合当作恢复完成.  发现期间发生关闭或分组变化时 MUST 丢弃过时快照.

extension SHALL 监听 tab 的 groupId 变化及 tab group 创建、更新、删除, 以当前实际分组同步 managed 集合.  进入 managed 组的 tab MUST 通过既有 managed-tab-created 通知变为 relay 可见, 重复事件不得重复通知.  离开所有 managed 组的 tab MUST 释放其调试连接并清空观测缓存, 通过既有 managed-tab-removed 通知从 relay 移除, 不关闭页面、不影响其它 tab.  组更名导致成员资格变化时 SHALL 使用相同规则.  本规则不限制 MCP 工具通过显式 tabId 再次操作已出组的页面.

#### Scenario: 重启后首次弹窗不依赖 tabs_context
- **WHEN** service worker 重启后, 既有后台 managed tab 在首次 `tabs_context` 前打开有导航的 popup
- **THEN** extension 恢复当前 managed 集合并自动跟踪 popup; 组外源页面的 popup 仍不进组

#### Scenario: 页面移出与重新进入
- **WHEN** 用户把已观测的 tab 拖出 managed 组, 随后重新移入
- **THEN** 出组后调试连接与观测缓存被清理, 页面保持打开; 重新入组在旧连接释放后通知创建, 其它 tab 不受影响

#### Scenario: 组更名或解散
- **WHEN** managed 组改为其它名称或解散, 或普通组改名为 "mie managed"
- **THEN** 成员按实际分组退出或进入 managed 集合, 走相同的清理或创建通知

#### Scenario: 恢复查询失败与过时结果
- **WHEN** 首次恢复查询失败, 或查询期间页面已关闭或改变分组
- **THEN** 失败显式报告且后续操作可重试; 过时查询不得恢复已关闭或已出组的成员

### Requirement: 本机授权文件填入密码框

`set_password_from_file` SHALL 只接受 tabId, backendNodeId, filePath, expectedOrigin, expectedPathname 五个公开字段, 不接受明文或 frameId.  bridge MUST 按每次调用重新读取的本机 `~/.config/mie/password-grants.json` 精确匹配文件与目标 origin/pathname 三元授权.  未授权请求 MUST 在读取密码文件前失败.  grant 与密码文件 MUST 是规范绝对路径上的当前 uid 所有的 0600 普通文件, 禁止符号链接, 并经同一 no-follow 描述符进行有界读取和元数据检查.  密码 MUST 是非空、无 NUL 的严格 UTF-8, 上限 4096 bytes, 不 trim.

插件 MUST 在隔离执行环境的同一同步函数内核验顶层 document、连接中的真实 INPUT/password、精确 origin/pathname 和非 disabled/readOnly, 才执行原生 setter 及 input/change.  成功 MUST 仅返回 ok=true 和 backendNodeId.  来源失败、目标不匹配、设置失败 MUST 分别使用 INVALID_SECRET_SOURCE、SECRET_TARGET_MISMATCH、SECRET_INPUT_FAILED 固定消息, 不透传页面或系统原始异常.  bridge MUST 对该请求的回包应用固定结果白名单.  准备超时、客户端关闭、native 代次变化后 MUST 不发送, 已发送后失联 MUST 不自动重放.

本能力 SHALL 仅保证设置链路无明文回显, 不承诺页面脚本、网络请求或后续观测为 secret-free.  页面事件仍会运行; 目标页面及来源文件必须事先获得明确授权.  工具 MUST NOT 点击提交或删除来源文件, grant 撤销仅影响后续调用.

#### Scenario: 明确授权的密码框设置
- **WHEN** 来源文件与 grant 合法, 实际执行时节点和页面符合全部限制
- **THEN** 插件设置密码框并发送 input/change, 只返回 ok 与引用, 不返回值、长度或 hash

#### Scenario: 请求不能自行扩大文件授权
- **WHEN** 三元 grant 不匹配, 文件权限错误、为链接、过大或编码非法
- **THEN** bridge 返回固定 INVALID_SECRET_SOURCE, 不向 native 发送准备后的明文

#### Scenario: 过时或错误的页面目标
- **WHEN** 赋值时页面 origin/pathname 改变, 节点断开、属于 iframe、不是 password 或不可编辑
- **THEN** 插件在赋值前拒绝, 不因早期源码或 AX 观察曾显示密码框而跳过运行时检查

#### Scenario: 错误内容不回显凭据
- **WHEN** CDP、页面函数、对象清理或 native 响应含非预期内容
- **THEN** 设置链路仅输出固定安全错误或固定成功字段, 不透传原始内容

### Requirement: 本地观测历史存储

manifest SHALL 声明storage权限.  历史仅使用chrome.storage.local的mie.observationHistory.v1键, 启动读取时默认关闭, 已存在有效配置按其恢复.  不自动附着其它tab或恢复旧调试连接, 不将历史同步到外部服务.  读取和清理只访问本键, 不读取或删除其它扩展存储内容.

#### Scenario: 隔离profile与其它存储
- **WHEN** 两个profile分别操作历史, 或清理包含其它storage key的profile
- **THEN** 历史仅属于各自profile, 清理不影响其它key, 无网络同步请求
