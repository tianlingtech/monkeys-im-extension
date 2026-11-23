# agent-visual-feedback Specification

## Purpose
TBD - created by archiving change add-agent-visual-feedback. Update Purpose after archive.
## Requirements
### Requirement: 虚拟指针与点击动画
computer click (包括带 frameId 的点击) SHALL 在派发 mousePressed 之前, 把 top-level 文档中的虚拟指针移动到本次点击的顶层视口坐标, 并在 mousePressed 之前触发一次点击扩散动画.  指针已经存在且页面可见时, extension SHALL 等待移动动画结束后再派发按下事件, 等待时长 MUST 在 120..400ms 之间.  指针首次出现、页面不可见或指针已在目标点时 MUST NOT 等待.  computer scroll SHALL 把指针移到滚轮派发点.

#### Scenario: 点击前指针移到目标点
- **WHEN** 对可见页面上的按钮连续执行两次 computer click
- **THEN** 第二次 mousePressed 派发前, 页面的虚拟指针尖端位于该按钮的点击坐标, 且出现点击动画

#### Scenario: 后台 tab 不等待动画
- **WHEN** 对 visibilityState 为 hidden 的 tab 执行 computer click
- **THEN** 不增加动画等待时间

### Requirement: 操作期间边缘发光
computer click / type / key / scroll 与 form_input SHALL 点亮页面视口边缘发光并重置空闲计时.  空闲 3000ms 后, 发光与虚拟指针 SHALL 淡出.

#### Scenario: 输入时发光
- **WHEN** 执行 computer type
- **THEN** 页面视口边缘出现发光, 3000ms 内无新操作后淡出

### Requirement: relay 脚本操作期间显示提示
playwright 兼容脚本经 CDP relay 对 tab 发送非初始化类命令时, extension SHALL 点亮该 tab 的琥珀色边缘发光与 `MIE 正在操作, 请勿干预` 提示; 命令停止后 SHALL 转为 `MIE 刚刚操作` 并在 3000ms 后淡出.  会话初始化命令 (`*.enable`/`*.disable`、`Target.*`、`Browser.*`、`Emulation.*`、`Page.addScriptToEvaluateOnNewDocument` 等) MUST NOT 点亮提示.  relay 对顶层 tab 的 `Page.captureScreenshot` SHALL 在截图期间隐藏反馈层.

#### Scenario: 脚本点击时显示提示
- **WHEN** 脚本以 `connectOverCDP` 接入 relay 并对 managed tab 执行 `page.click`
- **THEN** 该 tab 显示边缘发光与操作中提示, 停止操作约 2 秒后转为刚刚操作, 再 3 秒后淡出

#### Scenario: 仅连接不点亮
- **WHEN** 脚本只接入 relay, 不对任何页面执行操作
- **THEN** managed tab 不出现提示

#### Scenario: relay 截图不含提示
- **WHEN** 脚本在操作后立即执行 `page.screenshot()`
- **THEN** 返回图片不含边缘发光与提示标签, 截图后提示恢复

### Requirement: 反馈层不干扰页面语义
反馈层 MUST 使用 `pointer-events: none`, MUST NOT 改变 click 命中检测结果, MUST NOT 出现在 read_page、find 或 get_page_text 的输出中.

#### Scenario: 反馈层存在时点击与读页
- **WHEN** 页面已显示虚拟指针, 随后在指针所在位置执行 computer click, 并调用 read_page 与 get_page_text
- **THEN** 点击命中指针下方的真实元素, 读页输出中没有反馈层节点或内容

### Requirement: 截图不含反馈层
computer screenshot SHALL 在截图前隐藏反馈层, 并在截图后恢复, 截图失败时也 MUST 恢复.

#### Scenario: 截图不含指针
- **WHEN** 点击之后立即执行 computer screenshot
- **THEN** 截图中没有虚拟指针和边缘发光, 截图后反馈层恢复可见

### Requirement: 反馈失败不影响操作
反馈层的任何失败 SHALL 以 console.warn 记录, MUST NOT 让原本会成功的工具调用失败, 也 MUST NOT 改变工具返回内容.

#### Scenario: 注入失败时点击仍成功
- **WHEN** 反馈层的 Runtime.evaluate 抛出错误
- **THEN** computer click 仍派发完整的鼠标事件序列并返回正常结果

