# iframe-page-text Specification

## Purpose

定义主 frame、同进程 iframe 与跨进程 OOPIF 的正文读取契约, 保留来源和父子关系, 限制发现与输出范围, 显式反馈部分读取失败.  规定临时调试连接的所有权、并发与清理, 保障现有 Playwright 子 session 不受影响.

## Requirements

### Requirement: 多 frame 正文输出

get_page_text 的 includeFrames=true SHALL 返回 {content:string}, content 为 JSON, 含 frames 数组、omitted 非负整数与 truncated 布尔值.  frames SHALL 包含主 frame 及发现的同进程 iframe/OOPIF, 按 DOM frame 包含关系深度优先, 每项含 frameId、parentFrameId、title、url、sourceTag、text 和 truncated; 主 frame parentFrameId SHALL 为 null.  frameId MUST 来自 Chrome DOM/frame 协议, 不根据 URL 猜测身份.  正文选择与噪声过滤 SHALL 复用主 frame 规则.

#### Scenario: 同源嵌套与跨站正文
- **WHEN** 页面含主正文、同源 iframe、其嵌套 iframe 和跨站 OOPIF, includeFrames=true
- **THEN** 四者正文均可读且来源/父子关系正确, script/style 等噪声排除; 省略 includeFrames 时仍仅返回原主 frame 文本

#### Scenario: 单 frame 失败
- **WHEN** 某 frame 已关闭、导航使执行上下文失效、求值异常或无法取得自有调试连接
- **THEN** 该 frame 输出明确 error, 其它 frame 正文仍可读, 不把读取失败伪装为空正文; 根 tab 不存在时沿用 TAB_GONE, 其它 attach 或发现 DOM 失败时整体返回 TOOL_ERROR

### Requirement: 多 frame 预算

最多 SHALL 读取 32 个 frame 正文, DOM 发现最多遍历 50000 个节点.  超限及省略 MUST 显式报告, omitted 为已发现但未输出的 frame 数量, 未进入远端文档的未知后代不计入该数.  最终 content MUST 不超过 maxChars, 先保留尽可能多的 frame 元数据再公平分配正文预算, 标明整体及各项截断.  主 frame 元数据本身超过预算 MUST 返回 TOOL_ERROR.

#### Scenario: 长正文与多 frame
- **WHEN** 主 frame 正文很长, 同时有 iframe 正文, 或发现超过 32 个 frame
- **THEN** 正文预算不会被主 frame 独占, 可容纳的 iframe 也有正文, 整体不超过 maxChars, 超限 frame 计入 omitted 且 truncated=true

### Requirement: 临时 OOPIF 连接归属

OOPIF 文本读取 SHALL 使用按 DOM owner.frameId 定位的自有 targetId 连接, 并在完成或失败后释放.  同 target 并发读取 MUST 串行或共享明确的连接所有权, 本次 attach 失败 MUST NOT detach 他方连接.  不修改 Playwright 现有 autoAttach 配置或 child session, 临时 targetId 调试事件 MUST NOT 误送入仅接受 tabId 的 relay 路由.

#### Scenario: 与 Playwright 并存
- **WHEN** Playwright 已附着跨站 iframe, MCP 同时读取 includeFrames=true
- **THEN** MCP 可读取 OOPIF 正文并清理本次直连, Playwright 原 child session 与后续 frameLocator 点击正常, autoAttach 配置未被覆盖

#### Scenario: 并发与失败清理
- **WHEN** 两个正文读取同时访问同 OOPIF, 或正文求值/连接释放失败
- **THEN** 不互相提前 detach, 正常读取结束无自有连接残留, 失败与清理错误显式反馈
