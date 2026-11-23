# network-request-details Specification

## Purpose

定义单条网络请求的详情查询契约, 通过请求标识读取有界脱敏请求头、响应头和按需文本响应体.  明确状态错误、缓存资格、重定向归属与连接生命周期失效, 为浏览器及 MCP 消费方提供一致的排障信息.

## Requirements

### Requirement: 单条网络请求详情

系统 SHALL 提供 read_network_request({tabId, requestId, maxChars?, includeBody?, includeRequestBody?, requestBodyFormat?, sessionId?}).  tabId 为正整数, requestId 长度 1..1024, maxChars 为 1..50000 且默认 20000, includeBody 默认为 true, includeRequestBody 默认为 false, requestBodyFormat可选text/base64/multipart且显式提供时要求includeRequestBody=true, sessionId 可选且长度 1..1024, 未知字段 MUST 拒绝.  返回 {content:string}, content 为 JSON 对象并包含 request, requestHeaders, responseHeaders, body, 仅 includeRequestBody=true 时额外包含 requestBody.  request SHALL 为当前 tab 对应 session 缓存内该 requestId 的最后一跳原摘要.  sessionId 缺省只查询根 session, 不自动搜索 child 或其它 tab.  显式 sessionId 必须拥有有效原生关联和观测连接, 否则拒绝.

#### Scenario: 请求列表后读取详情
- **WHEN** 先启用网络观测再完成一个 JSON 请求, 用列表的 requestId 读取详情
- **THEN** 返回该请求摘要, 两类 headers 与 body.state=available, text 字符串, truncated/redacted 布尔值, 原列表仍不输出 headers 或 body

#### Scenario: 参数与缺失请求
- **WHEN** 传入非法参数, 未知字段, 错误 tab 的 requestId 或已清空/淘汰的 requestId
- **THEN** 参数非法在边界拒绝, 缺失请求返回明确错误, 不返回其它请求内容

### Requirement: 有界脱敏 headers 与按需 body

已知认证查询参数的值 SHALL 在网络 URL 缓存与截断前替换为 [REDACTED], 包含 _vercel_jwt、_vercel_jwe、x-vercel-protection-bypass 及已知 token/key/password/session/signature 类名称.  名称比较 SHALL 忽略大小写并解码百分号编码, 重复参数逐项处理; 无法解码的参数名称 SHALL 保守遮罩其值.  普通业务参数及原始编码保持不变.  相同规则 SHALL 覆盖基础和 ExtraInfo header 中的绝对/相对 URL, 包含 Location, 同时保留 redacted 计数.  不保证未知参数、嵌套编码 URL 或任意业务正文已脱敏.

#### Scenario: 门禁查询凭据不回显
- **WHEN** 已观测请求及其重定向 Location 含合成 _vercel_jwt/_vercel_jwe, 值超过原始字段裁剪长度, 或使用重复/百分号编码名称
- **THEN** 缓存、请求摘要/详情和 pending 网络诊断 SHALL 不含原值或截断前缀, 仍保留普通业务 query; 历史 URL 继续移除全部 query/fragment, 不持久化凭据

#### Scenario: 异常栈来源 URL 的认证查询
- **WHEN** console 远程对象描述或异常 details.text 含直接 HTTP(S) 来源 URL, 查询含已知认证参数或参数之前有合法括号/单引号
- **THEN** 已知参数 SHALL 在文本裁剪及历史接收前遮罩, 不仅处理独立 url 字段; 不保证其它任意 console 内容安全, 允许敏感值末尾的栈位置随值一起省略

每条请求两类 headers SHALL 各最多 64 项, 字段最多 1024 字符, 各组序列化不超过 4096 字符, 包含 values 字符串字典、omitted/redacted 非负整数与 truncated 布尔值, redacted 表示保留项中值被脱敏的条数.  认证名称 Authorization、Proxy-Authorization、Cookie、Set-Cookie、token、key、secret、password 及常见前缀形式, 和不区分大小写的 x-atok header, SHALL 在缓存前脱敏.  JSON body 中对应敏感键 SHALL 脱敏, 文本中的 Bearer/Basic 凭据 SHALL 脱敏, 不输出原始值到诊断日志.  Headers SHALL 标记 source=base 或 extra-info 及 extraInfo=pending/available/unavailable.  网络栈补充字段只在按来源、requestId、redirect hop 正确匹配后采用, 不保证逐字节完整 wire headers.  responseHeaders 可另带原生 statusCode, 不覆盖摘要 status.  原生不保证事件齐全或顺序, 缺失补充事件不得伪造为空完整数据.  Body SHALL 只按需通过 Network.getResponseBody 获取, 不缓存或持久化.  最终 content MUST 不超过 50000 字符, 截断与脱敏标志明确.

#### Scenario: 脱敏与截断
- **WHEN** 请求/响应头含合成认证字段, JSON body 含嵌套 token/password, 或文本超过 maxChars
- **THEN** 输出无这些原始认证值, 普通字段可读, 超出部分截断并标明, 缓存与输出上限成立

#### Scenario: 不可读取正文的部分结果
- **WHEN** 已请求正文未完成/失败, 超过原始读取上限, 或 Chrome 明确报告正文已回收/无数据
- **THEN** 对应 body/requestBody SHALL 返回 state=unavailable, reason=not_finished/too_large/expired 和不含原始正文或凭据的 message, 保留当前元数据及另一侧可读正文.  两侧均失败也各自明确标记, 不伪装空正文, 不重放请求或缓存正文

#### Scenario: 关闭正文读取与提示
- **WHEN** 省略 includeBody, 或显式关闭任一正文读取
- **THEN** includeBody SHALL 仍默认 true, includeRequestBody 默认 false; includeBody=false 返回 body.state=omitted 且不读取响应体, includeRequestBody=false 不读取或附加请求体.  includeHeaders=false 不关闭正文读取.  正文失败消息 SHALL 提示对应关闭选项, 调用方必须核对每侧 state

#### Scenario: 原始上限与输出预算
- **WHEN** text 响应或请求的 CDP 原始字符串超过 1048576 个 UTF-16 code units
- **THEN** 对应正文 SHALL 返回 unavailable/too_large, message 说明上限在解码和 maxChars 截断前检查, 降低 maxChars 不能绕过; 不回显原始片段.  binary 响应继续受 1 MiB 限制, 不因 prefixBytes 减小而放宽

#### Scenario: 非正文可用性错误
- **WHEN** MIME/格式不匹配, 返回数据畸形, 编码非法, 未知 CDP 失败或观测生命周期失效
- **THEN** 整次调用 SHALL 继续明确报错, 不转换为部分成功; 不输出原始 CDP 错误中的任意凭据

#### Scenario: 空响应与 base64 文本
- **WHEN** HEAD/204/205 请求完成, 或文本响应以合法 base64 UTF-8 返回
- **THEN** 前者返回可用空文本, 后者正确解码后脱敏与截断, 不输出二进制 base64 作为文本

### Requirement: 详情与观测生命周期一致

详情 SHALL 与对应 session 及缓存条目共享 clear, 淘汰, detach, close, 重启边界.  在途 body 查询返回时 MUST 再确认观测实例与原条目仍有效, 已失效结果不得返回.  同 requestId 重定向 SHALL 选择最后一跳, 不把最终 body 关联到前一跳.

#### Scenario: 在途读取失效
- **WHEN** 读取 body 期间发生 clear/detach/close/淘汰或同 requestId 的新跳
- **THEN** 返回明确失效错误, 不返回旧 body, 其它 tab 继续正常读取

### Requirement: 请求体按需读取

includeRequestBody=true SHALL 按需读取当前最后一跳 Network.getRequestPostData, 默认text支持可判定文本/JSON/XML/JavaScript/form-urlencoded, 显式base64/multipart遵循request-body-formats规格, body 不缓存或写历史.  仅请求体读取不要求网络请求 finished, pending/failed 请求在 Chrome 仍保留正文时可读; 未完成响应体按部分结果标记, 或调用方可关闭 includeBody.  默认text的requestBody SHALL 为 available(含text/truncated/redacted/source), 新格式按各自结构输出; 仅原生明确hasPostData=false时返回absent.  默认text仍拒绝multipart和二进制.  显式新格式对不支持的MIME/metadata、未知 CDP 读取失败或在途失效 MUST 明确报错; 已识别的正文过期和原始长度超限 SHALL 返回该侧 unavailable 状态.  base64Encoded 为 true 时严格 UTF-8 解码, 缺省兼容旧协议文本.  JSON 敏感键、表单编码敏感键和 Bearer/Basic 凭据 MUST 脱敏.  请求体及响应体分别受 maxChars 限制, 合计 content 仍不超过 50000 字符.

#### Scenario: JSON 和编码表单
- **WHEN** 显式读取已完成 JSON 或 form-urlencoded POST 的请求体
- **THEN** 普通业务字段可读, 已知凭据脱敏, 返回请求体来源和截断状态, 默认调用不附加 requestBody

#### Scenario: 缺少请求体存在信号及 MIME
- **WHEN** 已观测请求没有原生 hasPostData 信号及请求 Content-Type, 显式启用 includeRequestBody 并使用 text 格式
- **THEN** 系统 SHALL 按需调用 Network.getRequestPostData 取得可用性结果, 不凭 GET/HEAD/POST 方法推断没有正文.  Chrome 明确报告 no post data 时 SHALL 返回 requestBody.state=unavailable、reason=expired, 提示可能无正文或 Chrome 已不再保留, 同时保留元数据和另一侧正文.  此结果 MUST NOT 伪装为 absent 或空文本; 若实际返回正文但 MIME 仍缺失, SHALL 继续明确拒绝格式不可判定的数据

#### Scenario: 空正文与无正文区分
- **WHEN** 原生明确 hasPostData=true 且可读的文本请求体是空字符串
- **THEN** 请求体 SHALL 返回 available 和空 text, 不返回 absent; 仅 hasPostData=false 才表示已知 absent.  显式 base64/multipart 在缺少所需 MIME 时仍 SHALL 在正文读取前报错, 未知 CDP 异常和在途生命周期失效仍整次失败

#### Scenario: 重定向和失效
- **WHEN** getRequestPostData 在途时同 requestId 进入下一跳或缓存清理
- **THEN** 拒绝旧查询结果, 不把下一跳数据关联给旧条目

#### Scenario: ExtraInfo 乱序与缺失
- **WHEN** 同 requestId 多跳的 ExtraInfo 在基础事件前或后到达, 某跳没有补充事件
- **THEN** 每跳数据只关联该跳, clear/淘汰后的迟到事件不复活请求, 未匹配的数据不替代其它跳, 304 补充状态不覆盖原摘要200
