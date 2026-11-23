# frame-element-actions Specification

## Purpose

定义当前 tab 内 iframe/OOPIF 的元素读取、引用身份与操作路由, 包括真实鼠标几何、文档生命周期、有界引用登记和文件输入边界.

## Requirements

### Requirement: 当前 frame 选择与引用归属

read_page/find/form_input/set_input_files 及 computer ref click SHALL 接受可选 frameId, 长度 1..256.  frameId SHALL 从当前 tab 的真实 DOM frame 关系解析, 包括同进程子 frame 与 OOPIF, MUST NOT 按 URL 或任意全局 target 猜归属.  未知、其它 tab 或已销毁的 frame MUST 明确失败.  节点操作 MUST 验证对应文档及 connected 状态, 失效 ref 不得落到其它文档.  显式 frame 操作 MUST 使用该 frame 成功 read_page/find 实际输出并登记的 MIE opaque 数字引用, 以 backendNodeId 参数传入但不等同原生节点 ID, 登记包含真实文档身份且有容量上限.  scoped 引用在当前实例内不复用, 跨实例以高熵随机种子隔离, 映射到真实节点和文档.  登记或操作期间导航不得把旧数字 ref 解释为新文档节点, 重启或淘汰后要求重新读取.  默认省略时保持根工具行为.  自有 target 连接 SHALL 串行使用并在成功和失败后释放, 不释放其它调用方持有的连接.

#### Scenario: 读取后操作同名控件
- **WHEN** 主页面及两个子 frame 含同名按钮/输入, 选择其中一个 frameId 后读取 AX 或 find 并使用返回 ref 填写
- **THEN** 输出带 Frame 标识, 只有对应 frame 的节点变化, 主页面和其它 frame 不变

#### Scenario: frame 或节点失效
- **WHEN** frame 移除或导航后传入旧 frameId/ref, 或使用其它 tab 的 frameId
- **THEN** 返回明确错误, 不连接无关 target 或操作新的同名控件

#### Scenario: 跨 renderer 的引用数字复用
- **WHEN** frame 导航后 frameId 不变, 新 renderer 重用了某个 backendNodeId 数字, 调用方继续使用导航前的引用
- **THEN** 工具依据读时登记文档与当前文档不一致拒绝, 重新 read_page/find 即使碰到相同原生节点数字也签发不同引用, 旧引用仍拒绝, 只有新引用可操作

### Requirement: frame 点击几何与遮挡

computer 的 frameId SHALL 仅对 action=click 且仅提供 backendNodeId 有效.  点击 SHALL 滚动目标与必要祖先, 校验 leaf 和各层 owner frame 的命中及当前文档, 将目标点映射到根视口后派发真实鼠标序列.  不可确定几何或被遮挡时 MUST 拒绝, 不穿透祖先覆盖层.  响应 SHALL 保留命中结果, 增加 frameId 与 hit.frameId, x/y 为根视口 CSS 坐标.  hit.backendNodeId 为实际命中原生节点 ID, 不等同也不得作为下次操作的签发引用.

#### Scenario: 嵌套滚动与缩放
- **WHEN** 目标位于滚动或 CSS 缩放的嵌套 OOPIF, 通过 ref 点击
- **THEN** 正确目标接收真实鼠标 click, 坐标属于当前根视口, 不命中邻近控件

#### Scenario: 祖先遮挡
- **WHEN** 顶层或中间 frame 有覆盖层挡住目标点击位置
- **THEN** 返回遮挡错误, 目标与覆盖层均不因这次调用收到点击

#### Scenario: 命中 CSS 伪元素
- **WHEN** scoped ref 点击命中目标按钮或其后代的 CSSPseudoElement
- **THEN** 系统依据该伪元素的实际 element 验证所属文档与 connected 状态, 保留目标包含关系, 真实鼠标派发及移动后复核, 不因 wrapper 本身没有 ownerDocument 而误报 stale; 真实 Node 不得通过自定义 element 属性替换归属校验对象, 跨文档或已断开的实际元素仍拒绝

#### Scenario: frame 内多行链接
- **WHEN** 指定 frameId 按引用点击多行 inline 链接, 整体中心位于行间隙
- **THEN** 系统 SHALL 依次检查视口内内容片段中心的真实命中及祖先 frame 映射, 排除同进程 iframe 裁剪外片段, 再沿既有 frame 链映射到根视口, 保留 leaf/祖先遮挡校验和移动后的重新验证; 只有明确的遮挡或归属未命中可尝试下一片段, CDP 与文档失效错误不得吞掉

### Requirement: frame 内文件输入

set_input_files 的公开和内部已验证输入 SHALL 保留 frameId.  本机预检、文件名/大小回读、disabled/directory/multiple 验证及 clear 语义 SHALL 与既有 file-input 规格相同, 仅通过对应 frame 的连接执行 DOM 文件选择.

#### Scenario: OOPIF 选择与清空
- **WHEN** 在指定 OOPIF 文件控件选择本机合成文件, 随后传 files=[]
- **THEN** 该控件读到对应内容后被清空, 同名其它 frame 控件不受影响, 公开输入仍拒绝伪造 verifiedFiles
