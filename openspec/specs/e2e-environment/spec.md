# e2e-environment Specification

## Purpose
TBD - created by archiving change add-p0-extension-bridge. Update Purpose after archive.
## Requirements
### Requirement: 专用 Chrome 实例拉起
e2e 环境脚本 SHALL 以独立临时 `--user-data-dir` 和 `--load-extension=<构建产物>` 拉起专用 Chrome 实例 (附 `--no-first-run` 等去噪参数), 不触碰用户真实 Chrome profile.  macOS 上 SHALL 以 `open -g -n -a <app bundle>` 后台拉起 (经 `--env` 只传 `HOME`/`TMPDIR`, 经 `--stdout`/`--stderr` 追加写 chrome.log), 不把专用 Chrome 切到前台; 主进程 pid MUST 按解析软链后的可执行路径前缀与精确 `--user-data-dir` 参数识别, 识别失败时 MUST 结束该 user-data-dir 下的全部进程再报错.  重启路径 MUST 使用同一启动方式并保留 `--remote-debugging-port=0`.  脚本 SHALL 在拉起前把 native messaging manifest 写入该场景可用的位置并绑定稳定 extension ID, 全程无需人工操作.

#### Scenario: 一键起环境
- **WHEN** 运行 e2e 环境脚本
- **THEN** 专用 Chrome 启动, 插件已加载, bridge 被拉起, unix socket 在约定路径可连接, 且收到 hello 帧

#### Scenario: 不抢前台
- **WHEN** 用户在其他应用中工作时运行 e2e 脚本 (含浏览器重启)
- **THEN** macOS 前台应用不切换到专用 Chrome

#### Scenario: 不影响真实 Chrome
- **WHEN** 用户真实 Chrome 正在运行时执行 e2e 脚本
- **THEN** 真实 Chrome 的 profile 与运行状态不受任何影响

### Requirement: 环境清理
脚本 SHALL 提供清理模式: 关闭专用 Chrome 进程, 删除临时 user-data-dir 与本次注册的 native messaging manifest; 清理 MUST 只作用于本次创建的资源.

#### Scenario: 清理彻底且不越界
- **WHEN** 执行清理模式
- **THEN** 专用 Chrome 退出, 临时目录被删除, 用户全局的 native messaging 注册与其他 Chrome 实例不受影响

### Requirement: 协议级验收入口
e2e 验收 SHALL 可通过直接连接 unix socket (扮演 MCP client) 完成: 发送 tool_request 并断言响应, 不依赖 mie-mcp 仓库.  e2e 验收 SHALL 同时提供 playwright 驱动入口: 以 `playwright-core` 的 `chromium.connectOverCDP` 连接 relay 端点 (端点从 `cdp.json` 读取), 对 fixture 页完成真实操作并断言; environment-cli 的 JSON 输出 SHALL 增加 `cdpEndpointPath` 字段.  playwright 驱动入口 SHALL 覆盖 popup 跟踪: fixture 页 MUST 提供 `window.open` 触发器与 `target="_blank"` 链接 (目标均为 fixture 自身), `pnpm e2e:cdp` MUST 对两者各断言一次 popup 可见性, 且触发时 opener page MUST 保持后台 (不调用 bringToFront), 以覆盖 tabs_create 默认 active:false 的主用例.  e2e 包 SHALL 自带一个只服务 fixtures 目录的本地 http server (Node http, `127.0.0.1` 随机端口, 白名单文件, 另提供 `/api/data` 返回 `{"source":"server"}`), 供需要 http origin 的场景使用; `pnpm e2e:cdp` MUST 覆盖 cookie 增删查、跨站 iframe (顶层 `127.0.0.1`, iframe `localhost`) 与 route 拦截三组场景, 且每组 MUST 用对照断言 (前后状态或 mock/server 差异) 而非仅存在性断言.
  fixture server SHALL 提供 `/download/report.txt` (带 `Content-Disposition: attachment; filename="report.txt"`, 固定正文), compat 页 MUST 提供指向它的 `#download` 链接; e2e 环境 MUST 把隔离 profile 的默认下载目录设为临时目录内; `pnpm e2e:cdp` MUST 覆盖下载事件场景, 断言事件字段与默认下载目录中的文件内容.
  e2e 包 SHALL 提供 P1 页面工具的 socket 直连入口 `pnpm e2e:p1` (与 `pnpm e2e` 分文件), fixtures MUST 提供正文页 (`<nav>` 噪声 + `<script>` + `<article>` 正文, 正文长度超过 1000 字符) 与表单页 (select / checkbox / radio / 受控文本框, 各自用 input 或 change 事件监听把当前值回显到页内元素, 另含一个 file input、一个带计数回显的 "Increment" 按钮与 25 个 name 以 "Item" 开头的 link); `pnpm e2e:p1` MUST 覆盖 get_page_text 正文优先与截断、find 命中 / 零命中 / 超 20 条、form_input 四种控件设值后回显与 select 无匹配报错, 每项用对照断言.

#### Scenario: socket 直连跑通 P0 竖切
- **WHEN** 测试脚本连接 socket, 依次执行 tabs_create → navigate (示例页) → read_page → computer click → computer screenshot
- **THEN** 每步收到成功响应, 且点击效果可由后续 read_page/screenshot 证实

#### Scenario: playwright 驱动跑通
- **WHEN** 测试脚本用 `connectOverCDP(httpEndpoint)` 连接, 取默认 context, `newPage()` → `goto(fixture)` → `click("#increment")` → 读取计数文本 → `page.close()` → `browser.close()`
- **THEN** 计数文本为 "Count 1", 全程无超时, 关闭后 relay 端点可被再次连接

#### Scenario: 错 token 与并发连接
- **WHEN** 测试脚本以错误 token 请求 `/json/version`, 以及在已连接期间发起第二个 `connectOverCDP`
- **THEN** 前者收到 404 空体, 后者连接失败且第一个连接继续可用

#### Scenario: popup 两组场景
- **WHEN** 测试脚本在 fixture 页分别触发 window.open 按钮与 target=_blank 链接, 每次配合 `page.waitForEvent("popup")`
- **THEN** 两次均得到 popup page, `context.pages()` 加一, popup 内 `click("#increment")` 后计数为 "Count 1", socket 端 tabs_context 列出该 tab; window.open 组由 `popup.close()` 关闭后 pages 回落, target=_blank 组由 socket 端 tabs_close 关闭后 `popup.isClosed()` 为 true

#### Scenario: 后台空白 popup 无后续导航
- **WHEN** `pnpm e2e:cdp` 在后台 managed fixture 页分别触发 `window.open()`、`window.open("about:blank")` 和打开后同步 `document.write`/`document.close`, 不对 popup 执行导航
- **THEN** 三组均 MUST 收到一次 popup page 且 opener 为实际源 page, context 与 tabs_context 仅新增对应 tab, 同步写入内容保留; popup 无后续导航即可完成输入和点击, 分别覆盖 Playwright 与 socket 关闭路径, 关闭后 context 和 tabs_context 无残留.  Chrome tabs.url 保持 about:blank; 同步 document.write 隐式打开的文档允许继承源页面 URL, 不把 frame URL 与 tabs.url 视为相同字段

#### Scenario: http fixture server 生命周期
- **WHEN** `pnpm e2e:cdp` 启动
- **THEN** fixture server 在 `127.0.0.1` 随机端口就绪, 三组重场景复用同一实例, 脚本结束 (含失败路径) 后端口释放

#### Scenario: playwright 兼容性三组场景
- **WHEN** 测试脚本对 `http://127.0.0.1:<port>/compat-page.html` 依次执行 cookie 增删查, 跨站 iframe frameLocator 点击, route 拦截 `/api/data`
- **THEN** cookie 组: addCookies 前 `context.cookies()` 为空, 之后 `document.cookie` 与 `context.cookies()` 均含该值, clearCookies 后为空; iframe 组: iframe 的 `frame.url()` host 为 `localhost`, 点击后 iframe 内文本更新, 且确认本场景内收到 type 为 iframe 的子 session attachedToTarget (收不到即该组 FAIL, 顶层结果 MUST 为 FAIL 且进程退出码非 0, 不得以 SKIPPED 放行); route 组: 未 route 时页面显示 `server`, route 后显示 `mock`

#### Scenario: 下载事件场景
- **WHEN** 测试脚本对 compat 页 `Promise.all([page.waitForEvent("download"), page.click("#download")])`
- **THEN** `suggestedFilename()` 为 `report.txt`, `url()` 以 `/download/report.txt` 结尾, 临时下载目录出现 `report.txt` 且内容等于固定正文

#### Scenario: P1 页面工具跑通
- **WHEN** `pnpm e2e:p1` 对正文页调用 get_page_text (默认与 maxChars=1000), 对表单页依次调用 find (命中 / 零命中 / "item") 与 form_input (文本框 "hello", select "Beta", select "Zeta", checkbox true, radio "true")
- **THEN** get_page_text 含 article 正文且不含 nav 与 script 文本, 截断组含 Truncated 标记且保留 Title 行; find 命中组返回的 ref 经 computer click 后页面计数更新, 零命中组返回 No elements matched, "item" 组恰好 20 行加 narrow 提示; form_input 四组回显区各自更新, "Zeta" 组收到 TOOL_ERROR 且 select 值未变; 脚本以退出码 0 结束并清理环境

### Requirement: 观测工具真实浏览器验收

项目 SHALL 提供 pnpm e2e:observability, 使用隔离 CFT 与 socket 链路, 在本地 fixture 中触发 console 与请求事件并断言过滤/清空/tab 隔离/导航保留/失败信息.  环境 SHALL 复用既有所有权校验与清理机制, 不访问真实用户站点.  独立验收 SHALL 由 mie-tester 执行, P0/P1/CDP 回归有界执行各一次, 不以已有日志替代新能力的运行证据.

#### Scenario: 独立验收
- **WHEN** 完成工具实现并交付 mie-tester
- **THEN** 以真实事件与 socket 输出断言给出 PASS/FAIL/BLOCKED, 清理本次 Chrome/profile/fixture, 保留证据日志
