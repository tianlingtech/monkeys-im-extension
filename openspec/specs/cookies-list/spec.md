# Cookie 只读列举规格

## Purpose

为排查同名 cookie 在不同 domain/path 下的冲突提供只读列举能力, 返回 cookie 元数据, 不暴露明文值, 避免 cookie 作为会话凭据被泄露.

## Requirements

### Requirement: cookies_list 输入与查询范围

cookies_list SHALL 接受可选 profile, url, domain, name, 且 url 与 domain 必须恰好提供一个.  url 只接受 http/https, 返回 Chrome 会发送给该 URL 的 cookie (含父域 cookie); domain 去掉前导点后返回 domain 等于它或为其子域的 cookie; name 为精确过滤.  未知字段与非法值 MUST 在边界拒绝.

#### Scenario: 父域与子域同名 cookie
- **WHEN** profile 中同时存在 domain=.example.test 与 preview.example.test 的 chat-model, 调用 url=https://preview.example.test/ 与 name=chat-model
- **THEN** 两条都返回, 各自带 domain, hostOnly, path, expires, 调用方可以区分来源

### Requirement: 值默认打码

返回结果 MUST NOT 包含 cookie 明文值, 每条只给 valueLength 与 valueSha256 (值 UTF-8 的 sha256 前 12 位十六进制), 顶层 valueRedacted=true.  单次最多返回 200 条, total 给出实际数量, 超出时 truncated=true.  扩展缺少 cookies 权限时 SHALL 返回提示 reload 的 TOOL_ERROR.

#### Scenario: 不泄露明文
- **WHEN** cookie 值为会话 token 或业务值
- **THEN** 输出 JSON 中不出现该值, 调用方只能用已知候选值的 sha256 前缀比对
