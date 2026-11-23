# p1-tools Specification

## Purpose
P1 无状态页面工具 get_page_text / find / form_input 的行为: 正文抽取、关键词定位元素、直接对表单控件设值.
## Requirements
### Requirement: get_page_text 正文抽取
`get_page_text` SHALL 接受 `tabId` 、`maxChars` (范围与默认值与 read_page 相同) 与 `includeFrames` (布尔值, 默认 false), 在目标 tab 的主 frame 内按顺序尝试 `article`, `main`, `[role="main"]`, `[class*="articleBody"]`, `[class*="post-content"]`, `[class*="entry-content"]`, `.content`, `#content` 选取正文容器, 全部未命中时使用 `document.body`; 取文本前 MUST 移除 `script`, `style`, `noscript`, `template`, `svg` 的内容, 并把连续空白折叠为单个空格.  输出 SHALL 为 `{content: string}`, content 以 `Title: <document.title>`, `URL: <location.href>`, `Source: <容器标签名>` 三行开头, 空一行后接正文; 超过 maxChars 时 MUST 只截断正文并在末尾注明 `[Truncated: output exceeded maxChars.]`, 头三行 MUST 保留; 头三行加截断提示本身已超过 maxChars 时 MUST 返回 TOOL_ERROR 提示增大 maxChars, 不得静默截头.  页面求值抛异常时 TOOL_ERROR 的 message MUST 带上异常描述.  includeFrames=false 时不读取 iframe 内文本且保持上述输出; true 时 SHALL 按 iframe-page-text 规格返回带来源的多 frame JSON 文本.

#### Scenario: 正文优先
- **WHEN** 页面含 `<nav>` 导航文本、一段 `<script>` 与一个 `<article>` 正文, 调用 get_page_text
- **THEN** content 的 Source 行为 `article`, 正文含 article 文本, 不含导航文本与 script 内容

#### Scenario: 无正文容器回落 body
- **WHEN** 页面不含任何上述容器, 调用 get_page_text
- **THEN** Source 行为 `body`, 正文为 body 折叠空白后的文本

#### Scenario: 截断保留头部
- **WHEN** 以 maxChars=1000 对正文超过 1000 字符的页面调用 get_page_text
- **THEN** content 长度不超过 1000, 仍以 Title / URL / Source 三行开头, 末尾含 `[Truncated: output exceeded maxChars.]`

### Requirement: find 关键词匹配
`find` SHALL 接受 `tabId` 与可选 `query` (1 到 200 字符), 并按 semantic-find 规格支持 role/name/exact.  纯 query 调用 基于 `Accessibility.getFullAXTree` 对每个节点的 role, name, value 三个字段分别做大小写不敏感的子串匹配 (任一字段命中即命中, 不得把字段拼接后匹配以免跨字段误命中); `ignored` 节点与无 `backendDOMNodeId` 的节点 MUST 跳过.  输出 SHALL 为 `{content: string}`: 命中时每行 `[ref_<backendNodeId>] <role> "<name>"`, 节点 value 非空时 MUST 在行尾追加 ` value=<JSON 字符串>` 以便看出命中来源, 按文档顺序, 最多 20 行 (上限为单一常量, 提示文案与 tool description 由其派生), 超过 20 个命中时 MUST 在 20 行后追加一行 `More than 20 matches; narrow the query.`; 零命中时 content MUST 为 `No elements matched "<query>".`.  返回的 ref SHALL 可直接作为 computer click 与 form_input 的 backendNodeId.  find 的 tool description MUST 区分 query 子串与 role/name 语义过滤, 不得声称自然语言理解.  find 不返回坐标, 不受 maxChars 限制.

以上原格式和原生引用语义适用于省略 frameId 的调用.  scoped read_page/find SHALL 增加 Frame 前缀并返回签发数字引用, scoped form_input SHALL 增加 Frame 前缀, 后续操作必须携带同 frameId.  可选 frameId SHALL 按 frame-element-actions 规格选择当前 frame 并验证引用归属, 长度 1..256, 省略保持原行为.  computer 的 frameId 仅支持 backendNodeId click.

#### Scenario: 命中并可点击
- **WHEN** 页面含按钮 "Increment", 以 query "increment" 调用 find, 再以返回的 ref 调用 computer click
- **THEN** find 返回恰好一行 `[ref_N] button "Increment"`, 点击后页面计数更新

#### Scenario: value 命中可见且不跨字段
- **WHEN** 页面含 textbox "Email" 且 value 为 "saved@example.com", 按钮 "Save"; 分别以 query "saved@" 与 "on sa" 调用 find
- **THEN** 前者的输出包含行 `[ref_N] textbox "Email" value="saved@example.com"` (Chrome 会把 value 同时暴露为 StaticText 子节点, 该行同样命中属正常); 后者零命中 (不因 role "button" 与 name "Save" 拼接而命中)

#### Scenario: 零命中
- **WHEN** 以页面中不存在的文本调用 find
- **THEN** content 为 `No elements matched "<query>".`

#### Scenario: 超过上限
- **WHEN** 页面含 25 个 name 以 "Item" 开头的 link, 以 query "item" 调用 find
- **THEN** content 恰好含 20 行 ref 行, 且最后一行为 `More than 20 matches; narrow the query.`

### Requirement: form_input 直接设值
`form_input` SHALL 接受 `tabId`, `backendNodeId` 与 `value` (string 不超过 65536 字符 | boolean | number), 先对目标执行 `DOM.scrollIntoViewIfNeeded`, 再在目标节点上按控件类型设值:
- `select`: 匹配 `option.value` 或 option 文本 (去首尾空白) 等于 `String(value)` 的选项.  无匹配 MUST 返回 TOOL_ERROR, 不回显可用选项, 不得静默设值.
- `input[type=checkbox]` 与 `input[type=radio]`: 目标状态由 `true`/`false` 或字符串 `"true"`/`"false"` 决定, 其它值 MUST 返回 TOOL_ERROR; 目标状态与当前 `checked` 不同时 MUST 通过原生 `click()` 切换, 切换后 MUST 重新读取 `checked`, 与目标状态仍不一致时 (radio 无法取消勾选、控件 disabled、页面 handler 阻止默认行为) MUST 返回 TOOL_ERROR 而非静默成功, radio 传 `false` 的 message MUST 指引改为选中同组其它 radio
- `input[type=file]`: MUST 返回 TOOL_ERROR 指向 set_input_files 专用工具
- 其它 `input` 与 `textarea`: MUST 通过对应原型的原生 value setter 设值
- `isContentEditable` 元素: 设 `textContent`
- 其它元素: MUST 返回 TOOL_ERROR 说明不可设值
除 checkbox/radio (由 click 自带) 外, 设值后 MUST 在目标上派发 `bubbles: true, composed: true` 的 `input` 与 `change` 事件.  成功输出 SHALL 为 `{content: string}`, 说明 ref 和 matched 或 checked 状态, 不回显页面值.  backendNodeId 不存在时 MUST 返回 TOOL_ERROR.

#### Scenario: 公开元数据和敏感字段
- **WHEN** 原生 number 字段含明确的 token 计量名称, 原生 text 字段含明确的 token 名称标识, 或原生 select 的 name 为 `apiKeyId`
- **THEN** 对应公开标识 SHALL 允许参与常规设值.  password, hidden, 验证码, autocomplete 或其它字段元数据标记为凭据的控件 MUST 拒绝.  结果和错误不得回显原值或可用选项.

以上原格式和原生引用语义适用于省略 frameId 的调用.  scoped read_page/find SHALL 增加 Frame 前缀并返回签发数字引用, scoped form_input SHALL 增加 Frame 前缀, 后续操作必须携带同 frameId.  可选 frameId SHALL 按 frame-element-actions 规格选择当前 frame 并验证引用归属, 长度 1..256, 省略保持原行为.  computer 的 frameId 仅支持 backendNodeId click.

#### Scenario: 受控文本框
- **WHEN** 对一个由 input 事件监听回显值的文本框调用 form_input value "hello"
- **THEN** 响应成功, 页面回显区显示 "hello"

#### Scenario: select 按文本匹配
- **WHEN** 对含选项 value=b 文本 "Beta" 的 select 调用 form_input value "Beta"
- **THEN** select 的值为 "b", change 监听的回显区显示 "b"

#### Scenario: select 无匹配
- **WHEN** 对同一 select 调用 form_input value "Zeta"
- **THEN** 返回 TOOL_ERROR, select 的值未改变, 输出没有可用选项或原值

#### Scenario: checkbox 与 radio
- **WHEN** 对未勾选的 checkbox 调用 form_input value true, 再对未选中的 radio 调用 form_input value "true"
- **THEN** 两者均变为选中, 各自的 change 回显区更新; 再次以 true 调用不再触发 change

#### Scenario: radio 无法取消勾选
- **WHEN** 对已选中的 radio 调用 form_input value false
- **THEN** 返回 TOOL_ERROR, message 说明 radio 不能取消勾选并指引选中同组其它 radio, radio 仍为选中

#### Scenario: 不支持的元素
- **WHEN** 对一个 `<div>` (非 contenteditable) 或 `input[type=file]` 调用 form_input
- **THEN** 返回 TOOL_ERROR, message 说明原因
