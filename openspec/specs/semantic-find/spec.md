# 语义查找规格

## Purpose

定义基于浏览器可访问性角色和名称的结构化元素查找, 明确输入条件组合, 大小写及空白处理, 并保持既有关键词查询和可操作引用输出兼容, 使调用方可以准确选择页面控件且不依赖自然语言模型或自行计算 HTML 名称.

## Requirements

### Requirement: 语义过滤输入

find SHALL 接受 tabId 与可选 query, role, name, exact.  tabId 为正整数, query 长度 1..200, role 长度 1..100 且不得全空白, name 长度 0..200, exact 布尔值默认 false.  query/role/name 至少提供一个.  exact=true 必须同时提供 name; 空或全空白 name 只有 exact=true 合法.  未知字段与类型错误 MUST 在边界拒绝.

#### Scenario: 有效与无效条件
- **WHEN** 只传 role, 只传合法 name, role+name, 或纯 query, 以及只传 tabId/exact=true, 非法类型, 超长值和空白 role
- **THEN** 有效条件接受, 无查询条件或非法字段拒绝且不调用浏览器查找

### Requirement: 角色与可访问名称组合

role SHALL 去首尾空白后与 AX role 整字段大小写不敏感比较.  name 与 AX name SHALL 折叠连续空白并 trim, exact=false 用大小写不敏感子串, exact=true 用大小写敏感整名比较.  query 若提供 SHALL 保持原有各字段独立 CI 子串语义.  多条件 MUST 全部匹配, 不根据 role/name/value 拼接生成命中.  名称 SHALL 来源于 Chrome AX, 不调用外部模型或自行解析 DOM 标签推断名称.

#### Scenario: 同名不同角色与精确匹配
- **WHEN** 页面有 button Save, button Save draft 和 link Save, 使用 role=button,name=Save,exact=true
- **THEN** 只返回 button Save; 默认 exact=false 时可以同时匹配两个 button, 不匹配 link

#### Scenario: 空白与名称来源
- **WHEN** AX 名称来自原生 label 或 aria-label, 名称含连续空白, 或用 name="",exact=true 查找未命名控件
- **THEN** 正确比较折叠后的可访问名称, 空白精确查询仅命中折叠后为空的名称

### Requirement: 语义结果兼容与可操作引用

语义结果 SHALL 复用 find 的文档顺序, ignored/缺少 backendDOMNodeId 排除, 最多 20 条和原 ref/value 文本格式.  role/name 存在时零命中返回 `No elements matched the semantic filters.`.  纯 query 调用 MUST 保持原零命中及 ref/value 输出.  主文档及 frame 结果中 AX disabled 属性为布尔 true 时 SHALL 追加 disabled=true, 不增加 DOM 查询, 不过滤禁用节点, 不改变点击行为; 属性缺失或非布尔 true 不追加, 不表示可操作保证.  返回 ref SHALL 可直接用于当前根 AX 范围内的 computer/form_input, 不自动执行交互或选择第一个模糊候选.

#### Scenario: 实际交互与结果上限
- **WHEN** 语义查找返回 button 或 textbox ref, 用该 ref 点击或设值, 或命中超过 20 个候选
- **THEN** 真实目标收到交互; 超限仅返回文档顺序前 20 项和原有缩小查询提示

### Requirement: CSS 选择器过滤

find SHALL 接受可选 selector (trim 后长度 1..500), 可单独作为查询条件, 也可与 query/role/name 组合且全部匹配.  selector SHALL 在主 frame 文档上执行 CSS 查询, 只保留同时存在于 AX 树且未 ignored 的元素, 输出与 ref 格式不变; 与 frameId 同时提供 MUST 在边界拒绝.  零命中返回 `No accessible elements matched selector "<selector>".`; 当 selector 在 DOM 中有匹配但全部不在 AX 树 (aria-hidden 或 inert) 时, SHALL 改为返回 DOM 匹配数量并提示可能有打开的 dialog 或 menu.  非法选择器返回 TOOL_ERROR `Invalid CSS selector`.

#### Scenario: 按 data-testid 定位
- **WHEN** 页面有 `[data-testid="model-selector"]` 按钮, 调用 find selector=`[data-testid="model-selector"]`
- **THEN** 返回该按钮的 ref 与可访问名称, 该 ref 可直接用于 computer 点击

### Requirement: 结果位置信息

find SHALL 接受可选 includeBox, 为 true 时在每条有布局的结果后追加 `box=[x,y,width,height]` (视口 CSS 像素, 取整), 没有布局的结果保持原格式; 未提供时输出 MUST 与原格式一致.  includeBox 与 frameId 同时提供 MUST 在边界拒绝.

#### Scenario: 区分同名按钮
- **WHEN** 列表每行各有一个名为 More 的按钮, 调用 find name=More includeBox=true
- **THEN** 每条结果带各自的 box, 调用方可以按坐标对应到所在行

#### Scenario: 禁用状态快照
- **WHEN** find 命中 AX 报告 disabled=true 的原生按钮, fieldset 继承禁用按钮或 aria-disabled 控件
- **THEN** 结果 SHALL 追加 disabled=true, 保留原引用与匹配规则; 该标记仅表示当前 AX 快照, 不代替 wait_for enabled 或动作后的状态核对
