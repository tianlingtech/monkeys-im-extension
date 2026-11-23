# cdp-relay Specification

## Purpose
TBD - created by archiving change add-cdp-relay. Update Purpose after archive.
## Requirements
### Requirement: loopback ws 端点与 token 鉴权
bridge SHALL 在 `127.0.0.1` 的随机空闲端口上监听 HTTP/WebSocket 服务作为 CDP relay 端点, 且 MUST NOT 绑定任何非 loopback 地址.  bridge 每次启动 SHALL 生成 32 字节加密随机 token (hex 编码).  服务只响应两类路径: `GET /<token>/json/version` (兼容尾部 `/`) 返回 JSON, 其中 `webSocketDebuggerUrl` 为 `ws://127.0.0.1:<port>/<token>`; WebSocket upgrade 于 `/<token>`.  其他任何路径、错误 token、非 GET 方法 MUST 返回 404 空体 (HTTP) 或直接拒绝 upgrade, 且响应不得区分"路径不存在"与"token 错误".  relay 默认开启, 与 unix socket 服务同生命周期.

#### Scenario: playwright 以 http 端点接入
- **WHEN** 调用 `chromium.connectOverCDP("http://127.0.0.1:<port>/<token>")`
- **THEN** playwright 先取得 `/json/version` 中的 `webSocketDebuggerUrl`, 再建立 ws 连接并成功返回 Browser 对象

#### Scenario: playwright 以 ws 端点接入
- **WHEN** 调用 `chromium.connectOverCDP("ws://127.0.0.1:<port>/<token>")`
- **THEN** 直接建立 ws 连接并成功返回 Browser 对象

#### Scenario: 错误 token 不泄漏
- **WHEN** 以错误 token 请求 `/json/version` 或发起 ws upgrade
- **THEN** HTTP 返回 404 空体, ws upgrade 被拒绝, 响应内容与请求不存在的路径完全一致

#### Scenario: 只绑 loopback
- **WHEN** 检查 relay 监听地址
- **THEN** 地址为 127.0.0.1, 本机非 loopback 接口上不可达

### Requirement: 端点发现文件
bridge SHALL 在 relay 监听成功后, 于 socket 同目录 (`$TMPDIR/mie-bridge/<uid>/`, 0700) 写入 `cdp.json` (权限 0600), 内容为 `{ "port", "token", "httpEndpoint", "wsEndpoint" }`; 写入 MUST 原子 (临时文件 + rename).  bridge 正常退出或看门狗退出时 SHALL 删除该文件.  `packages/tool-defs` 的 socket-path 入口 SHALL 导出 `getBridgeCdpEndpointPath()` 推导该路径.

#### Scenario: 客户端脚本发现端点
- **WHEN** bridge 已启动, 脚本读取 `getBridgeCdpEndpointPath()` 指向的文件
- **THEN** 得到可直接传给 `connectOverCDP` 的 `httpEndpoint` 与 `wsEndpoint`, 文件权限为 0600

#### Scenario: 退出清理
- **WHEN** bridge 进程退出 (正常或看门狗)
- **THEN** `cdp.json` 不再存在

### Requirement: 按 profile 名查询端点
bridge 包 SHALL 提供 `mie-cdp-endpoint [--profile <name>]` 命令 (缺省 default), 从 profile 注册目录找到名称匹配且 bridge 进程存活的记录, 读取其 `cdp.json`, 向 stdout 输出 `{ "profile", "httpEndpoint", "wsEndpoint" }` 一行 JSON.  名称非法、不存在或已离线时 MUST 以非零退出码失败并在 stderr 说明.  下游脚本 SHALL 只依赖该命令输出, 不依赖注册文件格式.

#### Scenario: 查询在线 profile
- **WHEN** 运行 `mie-cdp-endpoint --profile profile3` 且该 profile 在线
- **THEN** 输出可直接传给 `connectOverCDP` 的 httpEndpoint

#### Scenario: 查询离线 profile
- **WHEN** 查询的 profile 未注册或其 bridge 进程已退出
- **THEN** 退出码非零, stderr 说明 profile 不在线

### Requirement: relay 创建的 tab 归属
extension SHALL 在每次 relay 连接建立时生成新的 relay owner id (UUID), 经 relay 创建的 tab 以该 id 作为 ownerSessionId, 其弹出页沿用同一归属.  `tabs_context` 的每个 tab SHALL 返回 `ownerKind` (`mcp` | `relay` | null), 顶层 SHALL 返回 `relayOwnerId` (当前 relay 连接的 id, 未连接为 null).  `ownerKind` 为 relay 且 ownerSessionId 不等于 `relayOwnerId` 的 tab 即为已结束连接遗留的 tab.

#### Scenario: 区分遗留的 relay tab
- **WHEN** 一个 relay 连接创建 tab 后断开, 新的 relay 连接再创建 tab
- **THEN** 两个 tab 的 ownerKind 都是 relay, 仅新 tab 的 ownerSessionId 等于 relayOwnerId

### Requirement: 单 client 策略
relay SHALL 同一时刻只维持一个 playwright ws 连接.  已有连接时的新 upgrade 请求 MUST 被拒绝 (HTTP 409); 连接关闭后 relay MUST 立即恢复可接入, 且新连接的 tab 模型状态 MUST 从当前 managed 组重新构建, 不残留上一连接的 sessionId.

#### Scenario: 第二连接被拒
- **WHEN** 一个 playwright 已连接, 另一进程再次发起 ws upgrade
- **THEN** 第二个请求收到 409, 第一个连接不受影响

#### Scenario: 断开后可重连
- **WHEN** 第一个 playwright 调用 `browser.close()` 后, 第二个 playwright 连接
- **THEN** 第二个连接成功, 且 `Target.setAutoAttach` 后收到当前所有 managed tab 的 attachedToTarget 事件

### Requirement: 根 session 合成与 Target 事件
relay SHALL 在无 sessionId 的根 session 上自行回答: `Browser.getVersion` (返回 protocolVersion "1.3", 以及来自 extension 的真实 product/userAgent, 取不到时使用 `Chrome/mie-relay` 占位), `Browser.setDownloadBehavior` (空结果; chrome.debugger 不放行浏览器级下载配置, relay 不改变 Chrome 的默认下载行为), `Target.setAutoAttach` (启用自动 attach 并对每个已知 tab 执行 attach), `Target.getTargetInfo` (按 sessionId 返回缓存的 targetInfo), `Target.createTarget` (新建 tab 进 managed 组并 attach), `Target.closeTarget` (关闭对应 tab).  每个 tab attach 成功后 relay MUST 分配唯一的 relay 级 sessionId 并推送 `Target.attachedToTarget {sessionId, targetInfo, waitingForDebugger:false}`; tab 被关闭或 debugger 被 detach 时 MUST 推送 `Target.detachedFromTarget {sessionId, targetId}`.  未处理的无 sessionId 命令 SHALL 经任一已 attach 的 tab 转发到 chrome.debugger; 没有已 attach tab 时 MUST 回 CDP error.  其中 `Storage.getCookies` / `Storage.setCookies` / `Storage.clearCookies` MUST 通过目标 tab 的 Network.getAllCookies/setCookies/clearBrowserCookies 执行, 对 playwright 表现为该 relay 所属 profile 的 cookie jar 增删查, 不依赖 Chrome 进程默认 context.  结果 MUST 与 `context.cookies()` / `addCookies()` / `clearCookies()` 的语义一致, 包括分区 Cookie 的现有字段.  显式 browserContextId SHALL 先按目标 tab 当前原生 Target.getTargetInfo 验证一致再移除参数并执行; 身份缺失、非法参数或外来 context MUST 拒绝, 子 session 的三个 Storage Cookie 命令 MUST 拒绝.  失败不得回退为原 Storage 命令或其它 profile.
  下载事件 MUST 回流到根 session: tab session (含其子 session) 上的 `Page.downloadWillBegin` / `Page.downloadProgress` MUST 改名为根 session (无 sessionId) 的 `Browser.downloadWillBegin {frameId, guid, url, suggestedFilename}` 与 `Browser.downloadProgress {guid, totalBytes, receivedBytes, state}` 发给 playwright, 字段原样.  文件由 Chrome 按默认行为写入默认下载目录并按建议文件名命名; `download.path()` / `saveAs()` 与 `acceptDownloads: false` 不在支持范围.

#### Scenario: connect 握手
- **WHEN** playwright 连接后依次发送 Browser.getVersion 与 Target.setAutoAttach
- **THEN** 两者均得到成功响应, 且 managed 组内每个 tab 各收到一条 attachedToTarget

#### Scenario: Cookie 操作保持 profile 归属
- **WHEN** Playwright 连接命名 profile relay 并调用默认 context 的 Cookie 增删查, 同进程另一个普通 profile 保存同名不同值的 Cookie
- **THEN** 系统 SHALL 通过目标 tab 的 Network Cookie API 执行, 结果与该 tab 的页面/原生观察一致, 过滤和全部清除都不改变另一侧, 不向 tab 发送原始 Storage Cookie 命令

#### Scenario: Cookie context 身份不符
- **WHEN** Cookie 命令携带外来或不可核实的 browserContextId, 子 session, 非法参数, 或当前没有已附着 tab
- **THEN** 系统 SHALL 明确拒绝且不读写任何另一 profile 的 Cookie, 不回退到 Chrome 默认 context, 参数错误不回显 Cookie 内容

#### Scenario: newPage 与 close
- **WHEN** playwright 调用 `context.newPage()` 后 `page.close()`
- **THEN** 依次观察到 Target.createTarget 成功并伴随 attachedToTarget, 以及 Target.closeTarget 成功并伴随 detachedFromTarget; 该 tab 在 Chrome 中先出现在 mie managed 组再被关闭

#### Scenario: MCP 关闭 playwright 正在用的 tab
- **WHEN** playwright 持有某 tab 的 page 时, MCP client 对同一 tabId 调用 tabs_close
- **THEN** playwright 收到该 sessionId 的 detachedFromTarget, page 进入 closed 状态

#### Scenario: 默认 context 的 cookie 增删查
- **WHEN** playwright 对 `browser.contexts()[0]` 依次调用 `addCookies([{name, value, url}])`, 对该 url 的页面 `goto`, 读取 `document.cookie`, 调用 `context.cookies()`, 调用 `clearCookies()` 再 `context.cookies()`
- **THEN** `document.cookie` 与 `context.cookies()` 均含该 cookie, clearCookies 后 `context.cookies()` 为空, 全程无 CDP error

#### Scenario: playwright 等到下载
- **WHEN** playwright 对 page 点击指向 attachment 响应的链接并 `waitForEvent("download")`
- **THEN** 收到 Download, `suggestedFilename()` 为服务端文件名, `url()` 为该链接, 文件以建议文件名出现在 Chrome 默认下载目录且内容与服务端一致

#### Scenario: 非下载事件不受影响
- **WHEN** 页面在下载事件前后产生 Page.frameNavigated 等普通事件
- **THEN** 这些事件仍带原 sessionId 到达 playwright, 方法名不变

### Requirement: sessionId 路由与命令透传
带 sessionId 的 CDP 命令 SHALL 按以下规则路由: sessionId 为 relay 级 tab session 时, 转发为 `chrome.debugger.sendCommand({tabId}, method, params)`; sessionId 为该 tab 的子 session (来自 `Target.attachedToTarget` 事件中 extension 上报的 CDP sessionId) 时, 转发为 `sendCommand({tabId, sessionId}, ...)`; 未知 sessionId MUST 回 CDP error 而非静默丢弃.  来自 extension 的 `chrome.debugger.onEvent` MUST 以 relay 级 sessionId (顶层事件) 或原 CDP sessionId (子 session 事件) 转发给 playwright.  chrome.debugger 返回的错误 SHALL 以 `{id, sessionId, error:{message}}` 形式回给 playwright, message 保留 Chrome 原文.  page session 上的 `Target.setAutoAttach` MUST 原样透传 (不被根 session 的合成逻辑拦截), 使跨站 iframe 以 flatten 子 session 附着; 子 session 收到的 `Runtime.runIfWaitingForDebugger` 与后续命令 MUST 路由到该子 session, 子 session 的 `Target.detachedFromTarget` MUST 从路由表移除.  page session 上的 `Fetch.enable` / `Fetch.fulfillRequest` / `Fetch.continueRequest` 与 `Fetch.requestPaused` 事件 MUST 在 relay 有活跃 client 期间完整透传.

#### Scenario: 页面级命令透传
- **WHEN** playwright 对某 page 发送 Runtime.evaluate
- **THEN** 命令到达对应 tab 的 chrome.debugger 并原样返回结果

#### Scenario: 未知 sessionId
- **WHEN** 客户端用不存在的 sessionId 发送命令
- **THEN** 收到带 error.message 的响应, 不挂起

#### Scenario: 事件回流
- **WHEN** 页面在 playwright 已 Page.enable 后完成导航
- **THEN** playwright 收到带正确 sessionId 的 Page.frameNavigated 等事件

#### Scenario: 跨站 iframe 子 session
- **WHEN** playwright 对内嵌跨站 iframe (顶层 `127.0.0.1`, iframe `localhost`) 的页面 `goto` 并用 `frameLocator` 点击 iframe 内按钮
- **THEN** goto 在默认超时内完成, relay 收到该 iframe 的子 session attachedToTarget 并把 playwright 对子 session 的命令路由到 `{tabId, sessionId}`, iframe 内文本按点击更新, 页面关闭后子 session 从路由表移除

#### Scenario: route 拦截 fetch
- **WHEN** playwright 对 page 调用 `page.route("**/api/data", route => route.fulfill({json:{source:"mock"}}))` 后触发页面内 fetch
- **THEN** 页面显示 `mock`; 未 route 时同一页面显示 `server`

### Requirement: managed 组可见范围
relay 可见的 tab 集合 SHALL 为 "mie managed" tab 组内的 tab: `Target.setAutoAttach` 只 attach 组内 tab; `Target.createTarget` 新建 tab MUST 加入该组; extension 上报的 tabs.onCreated 只在新 tab 属于该组时触发 relay 的 attach.  managed tab 内页面弹出的新 tab (`window.open`, `target=_blank`) 经 extension 自动进组后 MUST 同样对 playwright 可见: relay 在 autoAttach 下 attach 它并推送 `Target.attachedToTarget`, 其 `targetInfo` MUST 保留 Chrome 返回的 `openerId`, 使 playwright 能把新 page 作为 opener page 的 popup 事件暴露.  组外 tab 对 playwright 不可见, 对其发送的任何 sessionId 命令都不存在.

#### Scenario: 组外 tab 不可见
- **WHEN** 用户 Chrome 中存在多个非 managed 组的 tab, playwright 连接并 setAutoAttach
- **THEN** `browser.contexts()[0].pages()` 只包含 managed 组内的 tab

#### Scenario: MCP 新建的 tab 对 playwright 可见
- **WHEN** playwright 已连接时, MCP client 调用 tabs_create
- **THEN** playwright 收到该 tab 的 attachedToTarget, `context.pages()` 数量加一

#### Scenario: window.open 弹出页作为 popup 可见
- **WHEN** playwright 持有的后台 (未 bringToFront) page 执行 `window.open(fixture)`, 同时 `page.waitForEvent("popup")` 等待
- **THEN** popup 事件返回新 page, `context.pages()` 数量加一, 新 page 可执行 goto/click, `popup.close()` 后 `context.pages()` 回落

#### Scenario: target=_blank 弹出页作为 popup 可见
- **WHEN** playwright 对后台 page 内 `<a target="_blank">` 执行 click, 同时 `page.waitForEvent("popup")` 等待
- **THEN** popup 事件返回新 page, `context.pages()` 数量加一

#### Scenario: MCP 关闭弹出页
- **WHEN** playwright 持有 popup page 时, MCP client 对该 tabId 调用 tabs_close
- **THEN** playwright 收到 detachedFromTarget, `popup.isClosed()` 为 true

#### Scenario: 动态出组使旧 session 失效
- **WHEN** 已连接 relay 的 tab 离开 "mie managed" 组或其组改为其它名称
- **THEN** relay 收到 managed 移除通知并发送 `Target.detachedFromTarget`, 旧 tab 及子 session 命令返回未知 session 错误, 其它 tab session 保持可用

#### Scenario: 入组恢复可见性
- **WHEN** 页面重新进入 managed 组且 relay 已启用 autoAttach
- **THEN** relay 分配新 session 并发送 `Target.attachedToTarget`, 重复分组通知不重复创建 session

#### Scenario: attach 期间出组不复活旧 session
- **WHEN** 某 tab 的 attach 或 Target.getTargetInfo 尚未返回时收到 managed 移除通知, 随后旧请求完成
- **THEN** relay 不得为旧 attach 建立 session, 旧请求失败不得删除重新入组后建立的新状态

### Requirement: 后连客户端的活动状态同步

扩展 SHALL 记录有效 Target 附着, Runtime execution context 与真实 Inspector.workerScriptLoaded 就绪状态, 后连 relay 在请求相应附着/Runtime 域时获得尚未收到的活动状态.  Target 按父子依赖交付, context 与 worker 就绪按 session 交付.  缓存 worker 的附着同步 SHALL 等待父 session 当前初始化配置命令的响应, 以 bridge 实际 WebSocket 响应发送为边界, 先响应再交付, 避免页面客户端建立监听前丢失创建通知; 不等待无关 Runtime.evaluate/callFunctionOn, 不增加任意延时.  新发生的原生附着事件仍即时转发.  内部重放标记只在 extension/bridge 间传递, MUST NOT 出现在 Playwright 客户端消息中; bridge 每父 session 最多暂存 128 个 worker, 每条消息最多 20000 字符, 超限明确关闭该 relay 连接并报告错误, 断连或子树 detach 丢弃待交付状态.  worker 就绪 MUST 来自该有效 session 实际收到的 Inspector.workerScriptLoaded, 不根据 context 存在或 Chrome 版本伪造, 并与 context 销毁/清空和 session detach 一同失效.  destroyed/cleared/detach/root close 后失效状态 MUST NOT 重放, 同一客户端的真实事件与重放不得重复.  等待状态必须来自实际附着或恢复命令, 不伪造 waitingForDebugger 或为通过测试提前恢复 Playwright 的暂停目标.  每 tab 最多登记 128 个子 session 和合计 256 个活动 context, 每条快照最多 16384 字符; 超限或无法完整同步 MUST 明确返回错误, 不静默声称初始化完整.

#### Scenario: 观测先开启
- **WHEN** 观测先开启, 已有 OOPIF 和 worker, 随后连接 Playwright
- **THEN** 根与 child 活动状态均可用, 旧 iframe 正文/点击及 worker 求值成功, 相同 native 配置不重发状态时仍可同步

#### Scenario: 并发事件与重连
- **WHEN** 初始化期间发生 created/destroyed/detach, 或 relay 断开后重连
- **THEN** 只交付当前有效状态, 同连接不重复, 新连接独立初始化, 不重放失效子树

#### Scenario: 暂停配置并存
- **WHEN** Playwright 已设置 waitForDebuggerOnStart=true 后调用子 session 观测
- **THEN** 不覆盖该配置或提前恢复其暂停目标, 观测自行启用时使用 waitForDebuggerOnStart=false
