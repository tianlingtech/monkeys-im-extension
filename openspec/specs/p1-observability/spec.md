# p1-observability Specification

## Purpose

定义控制台与网络请求观测工具的输入输出, 按需采集生命周期, 有界缓存与事件摘要契约.  为 MCP 调用方明确过滤, 清空, 截断与错误反馈语义, 并限定真实浏览器事件的采集范围.

## Requirements

### Requirement: 观测工具输入与输出

系统 SHALL 提供 read_console_messages({tabId, pattern?, patternMode?, onlyErrors?, limit?, clear?, includeSubSessions?}) 与 read_network_requests({tabId, urlPattern?, patternMode?, limit?, clear?, includeSubSessions?}).  tabId 为正整数, limit 默认为 100 且范围为 1..200, clear/onlyErrors/includeSubSessions 默认为 false, 过滤串长度为 1..200, 未知字段 MUST 拒绝.  patternMode SHALL 为可选 substring 或 regex, 省略为 substring.  substring 保持 pattern 对 level/text 分别不区分大小写子串匹配, urlPattern 对 URL 区分大小写子串匹配.  regex SHALL 对相同字段分别做 RE2 搜索, 默认大小写规则相同并支持 RE2 inline flags, 不支持 lookaround/backreference.  regex 模式必须提供对应过滤串, 先验证长度再编译, 非法模式 MUST 在执行采集或 clear 前拒绝.  编译状态机最多 128 条指令, 超限 MUST 拒绝.  引擎 MUST 避免灾难性回溯.  先过滤再取最新 limit 条, 输出顺序为原始采集顺序.  返回 {content:string}, content SHALL 为 JSON 对象, 含 entries, dropped, invalidEvents, omitted, scope.  onlyErrors SHALL 包含 error, assert 与 exception.

#### Scenario: 默认参数和非法输入
- **WHEN** 调用工具只传合法 tabId, 或分别传 limit=0/201/1.5, 空过滤串, 额外字段
- **THEN** 前者使用默认值, 后者均返回输入错误

#### Scenario: 过滤与最近条目
- **WHEN** 已采集多条 console 与网络事件, 分别按 pattern/onlyErrors/urlPattern 与 limit=1 读取
- **THEN** 仅返回符合筛选条件的最新一条, 默认仍为字面匹配, omitted 表示匹配但未返回的条数

#### Scenario: 显式正则与非法模式
- **WHEN** regex 模式传入锚点/字符类/分支表达式或非法表达式, 以及高回溯风险的嵌套重复表达式
- **THEN** 合法模式按各自字段匹配并遵循先筛选后 limit/clear, 非法模式不发采集命令, 合法嵌套重复不阻塞扩展事件循环

### Requirement: 按需采集与生命周期

工具 SHALL 首次读取对应类别时完成 debugger attach 与 Runtime.enable 或 Network.enable, 启用前安装监听器, 同类并发启动 MUST 去重.  缺省只读取根 session.  includeSubSessions=true 时 SHALL 启用并读取已证明关联的 iframe, dedicated/nested worker 与 service_worker, 行为依照 subsession-observation 规格, 不保证启用前历史.  导航 SHALL 保留缓存.  根 debugger detach/tab 关闭/扩展重启 SHALL 清空, 旧初始化完成后不得复活旧缓存.  enable 失败 MUST 返回错误且允许重试.  外部 CDP client disable 域后的缺口不自动恢复, 文档 SHALL 说明重新 attach 的边界.

#### Scenario: 先启用再触发
- **WHEN** 首次读取, 随后产生 console.log/error 与未捕获异常或网络请求
- **THEN** 后续读取包含事件摘要, 不依赖 relay client 连接

#### Scenario: 隔离与清理
- **WHEN** 两个 tab 分别产生事件, 一个 tab 导航, 随后关闭或 detach
- **THEN** 两 tab 缓存互不混合, 导航仍保留记录, 关闭/detach 清空该 tab, 子 session detach 不清空根缓存

#### Scenario: 初始化失败与并发失效
- **WHEN** enable 失败, 或 enable 未完成时发生 detach/关闭
- **THEN** 工具返回错误, 下次可以重新初始化, 旧 promise 不复活状态

### Requirement: 有界缓存与显式清空

每 tab 每类的根与所有子 session 合计 SHALL 最多保留 500 条, 超限淘汰最早记录并增加 dropped.  文本字段 SHALL 最多 1024 字符, 截断可见; console 参数最多渲染前 20 项.  content SHALL 不超过 50000 字符, 输出预算不足继续省略最旧条目并计入 omitted.  clear=true SHALL 返回当前快照后清空该类全部缓存与计数, 不停止采集, 不修改浏览器 console 或其它类别.  非法已识别事件 SHALL 增加 invalidEvents, 不终止其它监听器.

#### Scenario: 缓存与输出上限
- **WHEN** 产生超过 500 条记录和超长文本, 读取 limit=200
- **THEN** 缓存和输出均受限, dropped/omitted 与截断标记明确可见, 不保存无限请求索引

#### Scenario: 过滤清空与迟到事件
- **WHEN** 带过滤 clear=true 读取, 随后收到已清空请求的 response/finish/fail
- **THEN** 该类所有旧条目被清空, 另一类不变, 迟到事件不复活旧条目, 后续新事件继续记录

### Requirement: 控制台与请求摘要

console SHALL 记录 Runtime.consoleAPICalled 与 Runtime.exceptionThrown 的 level/text/url/receivedAt.  参数仅渲染原始值或 CDP description, 不展开远程对象.  network SHALL 记录 requestId/method/url/type/receivedAt, 更新 response status/mimeType, loadingFinished 的 finished 状态和 loadingFailed 的 failed/errorText.  重定向每跳单独记录, 前一跳状态来自 redirectResponse.  网络摘要输出 MUST NOT 含 headers/body; 内部 SHALL 仅额外保留按 network-request-details 规格裁剪与脱敏的基础/ExtraInfo headers 和有界来源/关联/请求体类型元数据及最多1024字符、按认证文本规则脱敏的multipart Content-Type, MUST NOT 缓存 postData、response body 或其它原始事件字段.

#### Scenario: 成功失败与重定向
- **WHEN** 完成一个 200 请求, 一个 HTTP 404 请求, 一个网络失败和一个重定向链
- **THEN** 200/404 保留各自 HTTP 状态且正常结束, 网络失败有 failed 与原因, 重定向前后两跳均可见, 不含 body/headers

### Requirement: 可选观测历史投影

观测器 SHALL 为每个root live实例分配captureId, 在对应root/child观测初始化完成后, 对解析并接收的有效console或网络变化向可选历史发送白名单摘要快照.  初始化期间的浏览器缓存重发仅保留在原live缓存, 不补入历史.  历史模块仅在显式开启且存储健康时记录.  第一次live初始化等待历史加载结束, 加载失败不得阻断原live观测.  live clear, detach, close仅清live状态, 不删除独立历史, 工具描述必须指引observation_history clear.  历史记录不改变原500条缓存, 请求详情或child来源失效规则.

#### Scenario: 历史与live独立
- **WHEN** 开启历史记录后读取live clear或根detach, 再读取历史
- **THEN** live旧记录不可读但历史保留, 历史不成为详情资格; history clear不反向清live缓存
