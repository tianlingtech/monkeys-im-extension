# request-body-formats Specification

## Purpose

定义按需请求体读取的显式格式选择、二进制字节视图、multipart普通字段与文件省略规则, 统一来源/生命周期、脱敏、完整性声明和有界输出契约.

## Requirements

### Requirement: 显式请求体格式

read_network_request SHALL 支持requestBodyFormat可选text/base64/multipart, 显式字段要求includeRequestBody=true, 省略按旧text模式且不注入格式默认字段.  text保留此前请求体类型和脱敏行为, base64仅接受有效非文本且非multipart MIME, multipart仅接受multipart/form-data及可用Content-Type metadata.  格式/MIME不匹配 MUST 明确错误.  hasPostData明确false继续返回旧absent对象, 其它缺失不得伪造absent.

#### Scenario: 默认与非法格式
- **WHEN** 省略新字段, 或format非法/显式format但未开启includeRequestBody
- **THEN** 默认行为不变, 非法输入在查询正文前拒绝, 不返回未请求的新格式

#### Scenario: 禁止文本原始字节旁路
- **WHEN** 对text/plain、JSON/XML、urlencoded或multipart请求选择base64
- **THEN** MIME校验拒绝且不调用getRequestPostData, 原text模式脱敏规则不变

### Requirement: 二进制字节视图

base64成功请求体 SHALL 含state=available, format=base64, data字符串, byteLength, returnedBytes, truncated, redacted=false, source=Network.getRequestPostData, encodingSource=base64/utf8/legacy-utf8, completeness=unknown.  byteLength只表Chrome返回数据的完整解码字节数, returnedBytes为data的实际字节数.  raw最多1Mi字符, Base64必须合法且规范, 非Base64字符串按UTF8编码并保留BOM, 非法Unicode拒绝.  maxChars计data字符数, 裁剪 MUST 保持合法Base64和准确字节前缀, 不自动解压或解析业务格式.

#### Scenario: 任意内存字节和Blob
- **WHEN** 显式读取Uint8Array/Blob含0..255字节、非UTF8、压缩或空负载
- **THEN** 未裁剪时解码data与Chrome返回字节一致, 与服务端oracle核对实际可得范围, 空负载仍区别于absent

#### Scenario: 编码和输出预算
- **WHEN** Chrome返回true/false/缺省base64标志或非法编码, maxChars很小或两正文共同超过总预算
- **THEN** encodingSource真实标明来源, 非法编码报错, 输出合法Base64, returnedBytes正确且byteLength不因输出裁剪变化

### Requirement: multipart普通字段和文件省略

multipart成功请求体 SHALL 含state=available, source=Network.getRequestPostData, format=multipart, parts数组, partial=true, filesOmitted, omittedParts, truncated, redacted.  普通part为kind=field/name/value/truncated; 文件part为kind=file/name/filename/mimeType?/omitted=true, MUST NOT 含payload.  普通字段重复与顺序 SHALL 保留.  敏感字段值、字段内JSON已知敏感键、Bearer/Basic凭据和敏感文件字段的filename SHALL 脱敏.  即使Chrome返回内存File/Blob内容也 MUST 过滤所有文件payload.

#### Scenario: 文件混合表单
- **WHEN** 浏览器FormData包含重复字段、Unicode、合成认证字段和磁盘File或内存File/Blob
- **THEN** 普通字段及其顺序可读, 字段已脱敏, 文件只有元数据和省略标记, partial始终true

#### Scenario: 名称保真和畸形结构
- **WHEN** 名称含字面反斜杠、Unicode分隔字符, 或multipart缺boundary/关闭段/有效编码
- **THEN** 支持的浏览器名称保持原头参数文本, 不猜测百分号还原; 畸形结构显式拒绝, 不把预算后未解析尾部当成功

### Requirement: 结构和总体预算

multipart MUST 完整校验后裁剪, 最多128parts, 每part header最多8192bytes, name/filename各最多1024字符.  maxChars限制普通字段值累计长度, 整体content MUST <=50000字符.  元数据无法全留时 SHALL 从尾部省略完整part并增加omittedParts, filesOmitted保留全解析含义.  固定请求metadata即使零正文仍超预算时 MUST 明确错误.  已匹配当前来源/requestId/hop的ExtraInfo SHALL 在公开headers裁剪之外更新有界脱敏MIME/boundary元数据; 无Content-Type保留基础值, 有而无效则使读取拒绝.  同一跳元数据更新不得误判请求过期, 最后异步资格检查后 SHALL 用最新元数据再次校验格式并解析.  新格式 MUST 沿用来源/请求跳/clear/淘汰/detach/close/restart失效检查, 不缓存或持久化正文.

#### Scenario: 大量元数据与双正文
- **WHEN** 128个长字段名或文件名及响应正文让总JSON超过50000字符
- **THEN** 输出仍合法并在总上限内, 省略数量正确, 未把文件省略改成无文件或掩盖正文截断

#### Scenario: 在途失效与历史隔离
- **WHEN** getRequestPostData在途时clear/redirect/detach或child来源重建, 或启用历史后读取新格式
- **THEN** 失效查询拒绝, 另一个来源不受影响, 新格式正文和multipart metadata不出现在摘要/历史

#### Scenario: 重定向最终跳仅ExtraInfo含类型
- **WHEN** 自然307后的最终基础request事件没有Content-Type, 正确匹配的ExtraInfo包含multipart boundary, 或该字段超出公开headers预算
- **THEN** 使用当前跳独立有界元数据成功解析, 不借用前一跳boundary; 同跳读取期间更新元数据不误过期, 真正新跳仍拒绝旧结果
