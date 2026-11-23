# bridge-protocol Specification

## Purpose
TBD - created by archiving change add-p0-extension-bridge. Update Purpose after archive.
## Requirements
### Requirement: Unix socket 服务端与权限
bridge SHALL 在 native profile 注册后创建对应监听.  default 保持 `$TMPDIR/mie-bridge/<uid>/bridge.sock`, 命名 profile 使用 `/tmp/mie-<uid>-profiles/<UUID>/bridge.sock`.  目录 MUST 为当前用户所有且 0700, socket MUST 为 0600.  bridge 启动时若发现残留 socket 文件, MUST 先探测对端是否存活, 仅在确认已死时删除重建.  发现注册 SHALL 串行化并原子发布, 拒绝活跃同名或同 UUID.

#### Scenario: socket 创建与权限
- **WHEN** Chrome 拉起 bridge 并注册合法 profile
- **THEN** 在对应路径创建 socket, 目录 0700, socket 0600, 发布含实例身份的发现记录

#### Scenario: 残留 socket 清理
- **WHEN** 约定路径存在 socket 且确认对端已死
- **THEN** 删除残留文件并重建, 不删除活跃实例监听

### Requirement: hello 握手帧
bridge SHALL 在每个 client 建立连接后立即主动发送 protocol_version=1、bridge_version、tool_defs_version 的 hello, 已注册实例 MUST 包含 profile:{id,name,instanceId}.  之后才处理请求.  客户端请求可含 expectedProfile, bridge MUST 精确校验并核验 args.profile, 省略名称表示 default.  CDP 专用连接本身绑定单 profile, 不依赖全局默认路由.

#### Scenario: 连接后收到 hello
- **WHEN** client 连上已注册 socket
- **THEN** 第一帧为 hello, 两个版本合法, 身份与注册记录一致

#### Scenario: 身份不符拒绝执行
- **WHEN** 请求 expectedProfile 与当前实例不同或 profile 名称不符
- **THEN** 返回 PROFILE_IDENTITY_MISMATCH, 不向 extension 转发工具

### Requirement: 帧格式与请求响应
协议 SHALL 使用行分隔 JSON 帧 (每帧一行, `\n` 结尾). 请求帧为 `{"id":<string>,"type":"tool_request","tool":<string>,"args":<object>,"timeout_ms":<number, 可选>}`; 响应帧为 `{"id":<同请求>,"type":"tool_response","payload":<object>}` 或 `{"id":<同请求>,"type":"tool_response","error":{"code":<enum>,"message":<string>}}`. `payload` 与 `error` MUST 互斥. 帧类型 `event` SHALL 保留给 bridge 主动推送 (本 change 不实现, 但 client 收到未知 type 或 event 帧时 bridge 端行为已定义: bridge 不发送; 协议文档予以保留).

#### Scenario: 正常请求响应
- **WHEN** client 发送合法 tool_request
- **THEN** 收到 id 相同的 tool_response, 含 payload 或 error 之一

#### Scenario: 非法帧
- **WHEN** client 发送无法解析的 JSON 或缺少必填字段的帧
- **THEN** 收到 error code 为 TOOL_ERROR 的响应 (帧内有 id 时) 或该帧被忽略且连接不中断 (无法提取 id 时)

### Requirement: 错误码枚举
错误响应的 `code` SHALL 取自枚举: `BRIDGE_NOT_RUNNING` / `NOT_SENT` / `SENT_LINK_LOST` / `TIMEOUT` / `TAB_GONE` / `TOOL_ERROR`. 其中 `NOT_SENT` 表示请求未能发往 extension (可安全重试); `SENT_LINK_LOST` 表示请求已发出但 extension 链路在响应前断开 (副作用未知, error message MUST 提示先截图确认); `TAB_GONE` 表示目标 tab 已不存在. (`BRIDGE_NOT_RUNNING` 由 client 侧在连不上 socket 时自行合成, bridge 不发送.)

#### Scenario: extension 链路断开时的在途请求
- **WHEN** tool_request 已转发给 extension 但 native messaging 链路在响应前断开
- **THEN** 该请求收到 error code SENT_LINK_LOST, message 含副作用确认提示

#### Scenario: 请求未发出
- **WHEN** tool_request 到达时 extension 链路本就不可用
- **THEN** 收到 error code NOT_SENT

### Requirement: 超时归属
bridge SHALL 对每个 tool_request 计时: client 提供 `timeout_ms` 时使用之, 未提供时使用 bridge 默认值 (30000ms). 超时后 bridge MUST 回 error code `TIMEOUT` 的响应帧, 并丢弃此后到达的同 id 迟到响应.

#### Scenario: 请求超时
- **WHEN** extension 在 timeout_ms 内未返回结果
- **THEN** client 收到 TIMEOUT 错误响应; 之后 extension 的迟到结果不再产生任何发往 client 的帧

### Requirement: 多 client 复用
bridge SHALL 支持多个 client 同时连接, 并发请求的响应 MUST 路由回各自的来源 client, 不同 client 的相同 id 不得互相串扰.

#### Scenario: 两个 client 并发请求
- **WHEN** 两个 client 同时各发送一个 id 为 "1" 的 tool_request
- **THEN** 每个 client 各收到一条与自己请求对应的响应

### Requirement: 入站行缓冲上限与超限处理
bridge SHALL 先从入站缓冲提取完整行 (以 `\n` 分隔) 再对未完结的行片段计算上限 (1 MiB); 单行超限时, 若能从该行提取出合法 id 则 MUST 回 error code `TOOL_ERROR` 的响应帧, 无法提取 id 时 MUST 销毁该连接 (使 client 明确感知), 两种情况都 MUST NOT 破坏同连接后续帧的解析同步, 也 MUST NOT 丢弃同一批数据中已完整到达的其他合法帧.

#### Scenario: 超大帧与合法帧同批到达
- **WHEN** client 在一次写入中先发送一个完整的合法帧, 紧接一个超过 1 MiB 的行
- **THEN** 合法帧被正常处理并收到响应, 超限行按其可否提取 id 得到 TOOL_ERROR 响应或连接被销毁

#### Scenario: 超限请求不再静默挂起
- **WHEN** client 发送一个超过行上限的 tool_request
- **THEN** client 在 bridge 超时窗口之前就收到 TOOL_ERROR 响应或连接关闭事件, 不会无限等待

### Requirement: 出站背压
bridge 对每个 client 连接 SHALL 监控出站写入状态: 仅当 `writableLength` 超过阈值 (32 MiB) 时, MUST 停止向该 client 继续写入并销毁该连接, 防止停读 client 造成无界内存堆积; `socket.write` 返回 false 本身 MUST NOT 触发销毁 (它是大帧排队的正常信号, 只作为进入监控的提示); 正常读取的 client 接收任意尺寸的合法响应帧 MUST 完整到达; 其他 client 不受影响.

#### Scenario: 停读 client 被断开
- **WHEN** 一个 client 建立连接发出多个大响应请求 (如连续 screenshot) 但从不读取 socket
- **THEN** 该 client 的连接在写缓冲超过阈值后被销毁, bridge 进程内存不随之无界增长, 其他 client 的请求响应正常

### Requirement: socket 抢占串行化
并发启动的多个 bridge 实例对约定 socket 路径的 probe-unlink-listen 序列 SHALL 通过同目录 lockfile (open with O_EXCL) 串行化: 只有持锁者才允许探测、删除残留 socket 并监听; 未获锁的实例 MUST 不删除任何文件并以明确错误退出或重试, 停止时也只有当前持有 socket 所有权的实例才删除 socket 文件.

#### Scenario: 双实例并发启动
- **WHEN** 两个 bridge 进程同时启动并竞争同一 socket 路径
- **THEN** 恰有一个实例监听成功, 另一个不会删除胜者的 socket 文件, 也不会留下绑定在已删除 inode 上的孤儿监听

### Requirement: 畸形 extension 响应帧立即结算
bridge 从 extension 收到无法通过帧校验的响应时, 若能提取出对应 pending 请求的 id, MUST 立即以 error code `TOOL_ERROR` (message 含校验失败位置) 结算该请求, 而不是丢弃后让 client 等到超时.

#### Scenario: 协议漂移可诊断
- **WHEN** extension 返回的响应帧缺少必要键 (如 payload 改名), 但 id 可提取且对应在途请求
- **THEN** client 立即收到 TOOL_ERROR 响应, message 指明校验失败的字段路径, 而非等满 timeout 后收到 TIMEOUT

### Requirement: 文件选择请求本机预检

bridge SHALL 对 set_input_files 的 socket 与 requestTool 两入口使用相同预检, 验证本机绝对路径、可读普通文件, 不读取文件正文.  缺失、目录、不可读文件 MUST 在 native 发送前报错.  预检生成内部 verifiedFiles 名称/大小列表交 extension 校验, 公开客户端不得直接提供该字段.  预检时间 SHALL 计入请求总预算, 超时、客户端关闭、bridge 停止或 native 链路代际变化后 MUST NOT 晚发旧文件变更.

#### Scenario: 不存在路径与目录
- **WHEN** 文件请求包含不存在路径或目录, 即使 Chrome 原生命令可能返回占位文件
- **THEN** bridge 返回 TOOL_ERROR, native 无该请求, 既有文件选区不变

#### Scenario: 两入口与等待失效
- **WHEN** socket 或 requestTool 接收文件请求, 预检期间超时或连接失效
- **THEN** 两入口都执行预检, 超时/失效明确拒绝且无延迟 native 发送; 合法请求带内部名称/大小元数据转发

