# tool-defs Specification

## Purpose
TBD - created by archiving change add-p0-extension-bridge. Update Purpose after archive.
## Requirements
### Requirement: 单一来源的 tool 定义包
`packages/tool-defs` SHALL 导出每个 P0 与 P1 tool 的定义 (name, description, zod 输入 schema), 以及协议常量: `PROTOCOL_VERSION` (=1), 错误码枚举 (`BRIDGE_NOT_RUNNING`/`NOT_SENT`/`SENT_LINK_LOST`/`TIMEOUT`/`TAB_GONE`/`TOOL_ERROR`), socket 路径推导函数. extension 的 tool 分发表与 MCP server 的 tool schema MUST 都能仅从本包派生.

tool 输入 schema SHALL 派生为可被 MCP client 完整展示的 JSON Schema: 顶层 MUST 为单个 object (不得为 anyOf/oneOf 联合), 多态输入 (如 computer 的 action) 用枚举字段 + 按值校验必填表达; 字段级联合 (如 form_input 的 value) 允许.

#### Scenario: computer schema 顶层为对象
- **WHEN** 对 computer 的输入 schema 做 JSON Schema 派生
- **THEN** 顶层无 anyOf, `properties.action.enum` 列出 screenshot/click/type/key/scroll/wait 全部六项

#### Scenario: 导出完整性
- **WHEN** 导入 packages/tool-defs
- **THEN** 能获得全部 16 个 tool 定义 (tabs_context/tabs_create/tabs_close/navigate/computer/read_page/get_page_text/find/form_input/read_console_messages/read_network_requests/read_network_request/set_input_files/observation_history/set_password_from_file/profiles_list 及各自 schema)、PROTOCOL_VERSION、错误码枚举、socket 路径函数

#### Scenario: schema 可校验参数
- **WHEN** 用 navigate 的 zod schema 校验 `{url:"https://example.com"}` 与 `{url:123}`
- **THEN** 前者通过, 后者失败并给出字段级错误

#### Scenario: P1 schema 校验
- **WHEN** 用 form_input 的 zod schema 校验 `{tabId:1, backendNodeId:2, value:true}`、`{tabId:1, backendNodeId:2, value:"x"}` 与 `{tabId:1, backendNodeId:2}`, 用 find 的 schema 校验 `{tabId:1, query:""}`
- **THEN** 前两者通过, 后两者失败并给出字段级错误; form_input 的 JSON Schema 派生顶层为 object 且 value 为字段级联合

### Requirement: zod 作为 peerDependency 锁大版本
本包 SHALL 将 zod 声明为 peerDependency 并锁定大版本 (与 @modelcontextprotocol/sdk 兼容的大版本), 不得作为普通 dependency 引入第二份 zod 实例.

#### Scenario: 依赖声明
- **WHEN** 检查 packages/tool-defs 的 package.json
- **THEN** zod 出现在 peerDependencies 且版本范围锁定单一大版本, 不出现在 dependencies

### Requirement: 版本导出与握手对齐
本包 SHALL 导出 `TOOL_DEFS_VERSION` (与包 version 一致), 供 bridge 填入 hello 帧的 `tool_defs_version` 字段.

#### Scenario: 版本一致性
- **WHEN** 读取包的 version 字段与运行时导出的 TOOL_DEFS_VERSION
- **THEN** 两者相等

### Requirement: socket 层协议显式导出
`packages/tool-defs` SHALL 将协议定义按层拆为命名明确的两个入口: native 层 (extension↔bridge: tool_request 转发帧、tool_response、heartbeat) 与 socket 层 (bridge↔MCP client). socket 层入口 SHALL 导出 hello 帧 schema (`{type:"hello", protocol_version, bridge_version, tool_defs_version}`, 允许未知附加字段) 与 socket 侧帧类型定义, 并在类型/文档层面写明 socket 层语义: 未知字段 passthrough、错误码为开放集合 (校验方不得用封闭枚举拒绝未知码)、timeout_ms 可选 (缺省 30000ms)、tool_request 的 args 与成功 tool_response 的 payload MUST 为命名字段的 JSON 对象 (裸标量需包成 `{value: ...}`), 以及两端 schema 差异的方向分类法 (发送方严于接收方声明为健康的前向兼容; 发送方宽于接收方的闸为护栏失效, 应收紧发送方). bridge 构造 hello 帧 SHALL 使用该共享定义而非内联字面量.

#### Scenario: 对端可从共享包获得 socket 层契约
- **WHEN** MCP server 侧从 tool-defs 导入 socket 层入口
- **THEN** 可获得 hello 帧 schema 与 socket 帧类型, 且其校验语义不拒绝带未知字段的帧和未知错误码

#### Scenario: bridge 与共享定义一致
- **WHEN** 对比 bridge 实际发出的 hello 帧与 tool-defs 导出的 hello schema
- **THEN** 帧通过 schema 校验

#### Scenario: 对象契约写在入口文档
- **WHEN** 阅读 socket 层入口源文件的头部注释
- **THEN** 能找到 args/payload 必须为对象的约定与差异方向分类法的说明

### Requirement: 入口稳定性与纯增量演进
本次及后续 tool-defs 变更 SHALL 保持既有入口的向后兼容: `./schemas` 的既有 tool 定义与常量导出 (PROTOCOL_VERSION / TOOL_DEFS_VERSION / ERROR_CODES / ErrorCodeSchema 及既有帧 schema 导出名) 的名称与语义不得破坏或移除, 变更只允许纯增量; 本 change 将 TOOL_DEFS_VERSION 与包 version 同步 bump 至 0.12.0, `./socket-protocol` 入口的导出与 JSON Schema 派生 MUST 零变化 (仅允许注释变更), 且包 SHALL 保持 build 后 dist 完整 (下游以 file: 依赖读取 dist).

#### Scenario: 下游不受破坏
- **WHEN** 以 add-cdp-relay 交付时的导入方式 (./schemas 与常量) 编译使用本包 0.12.0
- **THEN** 编译与运行行为不变, 无需修改任何导入

#### Scenario: socket 层零变化
- **WHEN** 对比 0.4.0 与 0.12.0 的 `./socket-protocol` 导出名与各 schema 的 JSON Schema 派生
- **THEN** 完全一致

### Requirement: computer type 文本长度上限
`computer` 工具 `type` action 的 `text` 参数 SHALL 有长度上限 (65536 字符), 超限输入 MUST 被 zod schema 校验拒绝并给出字段级错误.

#### Scenario: 超长文本被拒
- **WHEN** 用 computer schema 校验 text 为 70000 字符的 type 请求
- **THEN** 校验失败且错误指向 text 字段

### Requirement: native 层 CDP 透传帧
`./native-protocol` 入口 SHALL 新增并导出 CDP 透传帧 schema: `cdp_command {id, type:"cdp_command", command, params}` (command 为 `chrome.debugger.attach` / `chrome.debugger.detach` / `chrome.debugger.sendCommand` / `chrome.tabs.create` / `chrome.tabs.remove` 封闭枚举, params 为对象)、`cdp_result {id, type:"cdp_result", payload | error:{message}}` (payload 与 error 互斥)、`cdp_event {type:"cdp_event", event, params}` (event 为 `chrome.debugger.onEvent` / `chrome.debugger.onDetach` / `chrome.tabs.onCreated` / `chrome.tabs.onRemoved` 封闭枚举)、`relay_state {type:"relay_state", connected:boolean}`.  `NativeIncomingFrameSchema` (bridge 收) SHALL 纳入 cdp_result 与 cdp_event; 新增 `NativeOutgoingFrameSchema` (extension 收) 纳入 tool_request、cdp_command、relay_state.  native 层保持严格校验 (不允许未知字段).  socket-path 入口 SHALL 新增 `getBridgeCdpEndpointPath()`, 返回 socket 同目录下的 `cdp.json` 路径.

#### Scenario: 帧校验
- **WHEN** 用 cdp_command schema 校验 `{id:"1", type:"cdp_command", command:"chrome.tabs.list", params:{}}`
- **THEN** 校验失败 (未知 command)

#### Scenario: 端点路径推导
- **WHEN** 调用 `getBridgeCdpEndpointPath({tmpDir:"/tmp", uid:42})`
- **THEN** 返回 `/tmp/mie-bridge/42/cdp.json`

### Requirement: iframe 正文输入隔离

GetPageTextInputSchema SHALL 增加 includeFrames:boolean 默认 false, ReadPageInputSchema 保持原样且拒绝 includeFrames.  两工具的原 tabId/maxChars 校验边界保持, 该输入增量不新增 tool.

#### Scenario: 兼容调用与非法输入
- **WHEN** get_page_text 省略 includeFrames 或传 true/false/非法类型, read_page 传 includeFrames
- **THEN** 省略时补 false, 两个布尔值接受, 非法类型与 read_page 的该额外字段均拒绝

### Requirement: 子 session 观测输入

两类观测列表 SHALL 增加 includeSubSessions:boolean 默认 false, 网络详情 SHALL 增加 sessionId 可选字符串且长度 1..1024.  该输入增量不新增工具, 不新增 socket/native 帧.

#### Scenario: 增量输入与兼容
- **WHEN** 旧调用省略新字段, 或显式传布尔开关及合法 sessionId
- **THEN** 旧调用保持根 session 默认行为, 新字段经公共边界精确转发, 非法类型与额外字段拒绝

### Requirement: find 语义查找 schema

FindInputSchema SHALL 维持顶层单 object 与 strict 校验, query 改可选, 增加 role/name/exact, 在运行时校验至少一个查询条件和 exact/name 依赖.  该输入增量不新增工具, protocol 保持 1, 公共输出包装不变.

#### Scenario: 默认值和 JSON Schema
- **WHEN** 旧 query 调用省略 exact, 或导出新 FindInputSchema 为 JSON Schema
- **THEN** 运行时补 exact=false, JSON Schema 顶层单 object 且仅 tabId 必填, 运行时跨字段校验仍有效

### Requirement: 历史工具增量定义

TOOL_DEFINITIONS SHALL 在末尾追加observation_history, 顶层输入为单object与action枚举, 跨字段约束运行时严格校验.  原13工具顺序和输入语义保持, 仅观测列表描述补充live clear与历史clear区别.  协议帧结构保持不变.

#### Scenario: 下游共享定义
- **WHEN** MCP从shared0.12构建工具列表并调用history
- **THEN** 列表14工具, 新工具输入可完整展示, 非法action组合在bridge连接前拒绝

### Requirement: 扩展可达能力增量 schema

tool-defs SHALL 以 0.13.0 导出既有 14 个工具, protocol 保持1.  frameId、patternMode、includeRequestBody 的输入与跨字段限制 SHALL 分别遵循 frame-element-actions、p1-observability、network-request-details 规格.  get_page_text MUST NOT 因共享 schema 继承而接受 frameId, 仍以 includeFrames 列举来源.  MCP/bridge/extension 边界 SHALL 使用同一 schema, 文件内部 enrichment 保留合法 frameId 并拒绝公开 verifiedFiles.  输出继续为既有 content 封装, consumer SHALL 透明转发新增字段.

#### Scenario: 默认兼容与边界拒绝
- **WHEN** 老客户端省略新字段, 或新客户端传入非法 frame/action 组合、regex 语法、includeRequestBody 类型
- **THEN** 默认行为保持, 非法输入在边界拒绝; patternMode 保持 wire 可选无注入默认键, includeRequestBody 默认 false

### Requirement: 请求体格式增量契约

tool-defs SHALL 以0.14.0提供可选requestBodyFormat=text/base64/multipart, 保持14tools/protocol1.  字段缺省不注入默认值, 显式提供但includeRequestBody不为true MUST 在schema边界拒绝.  原输入默认和text/absent输出不变, 新格式字段透明传给MCP, 消费侧不自行解码/重写正文.

#### Scenario: 共享校验与透明结果
- **WHEN** MCP调用新格式或非法组合
- **THEN** 合法参数原样进入bridge, 结果双通道一致, 非法组合在连接/发送前拒绝

### Requirement: 密码文件工具增量契约

tool-defs SHALL 以 0.15.0 在原 14 个工具末尾追加 set_password_from_file, 公开 schema 为 strict object, 仅包含 tabId/backendNodeId/filePath/expectedOrigin/expectedPathname 五个必填字段.  内部 PreparedPasswordInputSchema SHALL 用 secret 替代 filePath, 不导入公开工具列表, 严格拒绝额外字段.  原 socket JSON Schema 与 protocol=1 MUST 不变.  native 错误枚举 SHALL 追加 INVALID_SECRET_SOURCE/SECRET_TARGET_MISMATCH/SECRET_INPUT_FAILED, 固定安全消息 SHALL 共享导出供 bridge/extension 使用.

#### Scenario: 明文不属于公开参数
- **WHEN** 调用者提供 secret/value/text/frameId 或非法 origin/pathname
- **THEN** 公共 schema MUST 拒绝, MCP 不将明文当作合法工具参数转发

#### Scenario: 新工具派生与旧协议兼容
- **WHEN** 下游由共享定义构建工具列表与 native 错误校验
- **THEN** 15 个工具保持原顺序并新增安全文件输入, 新工具无顶层 union, socket 帧及原工具输入语义保持不变

### Requirement: 多 profile 共享契约

tool-defs SHALL 以 0.16.0 提供原 15 个工具的可选 profile 名称字段, 并追加 profiles_list, 总计 16 个.  省略 profile 不注入默认键.  profiles_list 的输入为 strict 空对象, 输出仅 profiles 数组, 每项含 id/name/instanceId/status=online.  共享包 SHALL 导出 profile schema 与 Node 路径入口.  protocol 保持 1, hello.profile/request.expectedProfile 为可选增量字段.  native 增加 profile_register/profile_status, 新增 PROFILE_NOT_FOUND/PROFILE_OFFLINE/PROFILE_CONFLICT/PROFILE_IDENTITY_MISMATCH 错误.  既有密码明文字段仍不属于公开输入.

#### Scenario: 公开 schema
- **WHEN** 客户端导出并校验工具
- **THEN** 顶层均为 object, 旧调用仍通过, 合法名称通过, 非法名称或额外明文拒绝

#### Scenario: 兼容与新身份
- **WHEN** 校验不含身份的旧 hello 或包含完整身份的新 hello
- **THEN** 两者均通过公共 schema, 不完整或非法身份拒绝, 命名路由要求新身份

