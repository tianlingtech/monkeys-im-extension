# Monkeys in Explore


MIE 是 monkeys.im Extension 的缩写, 是一个复用 Chrome 登录态的浏览器自动化扩展.  通过 MV3 extension, native messaging bridge 和本机 Unix socket 提供 tabs, navigate, computer, read_page 与 P1 页面工具.

通过[聊天侧栏](docs/monkeys-browser-chat.md)可在当前页面使用 Monkeys 聊天和浏览器工具.

支持[多个 Chrome profile](docs/multi-profile.md): 默认使用 `default`, 在扩展设置中命名其它 profile, MCP 每次操作可按名称选择独立的登录环境.

`tabs_create` 默认创建后台 tab 并返回标识, 不等待导航或 load; 启用 captureNetwork/captureConsole 且传入 URL 时, 先安装观测再导航并等待 load.  load 不代表业务页面已就绪, 交互前仍应通过 `wait_for` 等待目标元素或状态.

需要将已授权本机文件中的凭据填入密码框时, 使用 [密码文件输入](docs/password-file-input.md) 中的 `set_password_from_file`, 公开参数不携带明文.  该能力要求精确的本机文件与页面授权, 仅保证设置链路无回显, 不保证页面脚本或后续观测无敏感内容.

## 架构

```mermaid
flowchart LR
  Client[MCP client] -->|JSONL over Unix socket| Bridge[Native bridge]
  Playwright[Playwright] -->|CDP over loopback WebSocket| Bridge
  Bridge -->|Chrome native messaging| Extension[MV3 extension]
  Extension -->|chrome.tabs and CDP| Chrome[Chrome tabs]
  Defs[packages/tool-defs] --> Client
  Defs --> Bridge
  Defs --> Extension
```

socket 默认位于 `$TMPDIR/mie-bridge/<uid>/bridge.sock`.  目录权限为 `0700`, socket 权限为 `0600`.

共享协议按传输层拆分为 `@mie/tool-defs/native-protocol` 和 `@mie/tool-defs/socket-protocol`.  既有 `@mie/tool-defs/protocol` 仅作为 deprecated 兼容入口保留.

## Playwright CDP relay

bridge 默认在 `127.0.0.1` 随机端口开启 CDP relay.  发现文件位于 `$TMPDIR/mie-bridge/<uid>/cdp.json`, 其中 `httpEndpoint` 可直接交给 Playwright.  按 profile 名查询端点请用 `node packages/bridge/dist/cdp-endpoint.js --profile <name>` (缺省 default), 输出一行 `{ "profile", "httpEndpoint", "wsEndpoint" }` JSON, 不要直接读取 profile 注册文件.

```ts
const browser = await chromium.connectOverCDP(endpoint.httpEndpoint);
```

relay 只绑定 loopback, 每次启动生成新的 32 字节随机 token.  `cdp.json` 权限为 `0600`, 父目录权限为 `0700`.  同一时刻只接受一个 Playwright client, 断开后可重新连接.

经 relay 创建的 tab 归属于当次 relay 连接: `tabs_context` 中其 `ownerKind` 为 `relay`, `ownerSessionId` 为该连接的 id, 顶层 `relayOwnerId` 是当前连接的 id.  `ownerKind` 为 `relay` 但 `ownerSessionId` 不等于 `relayOwnerId` 的 tab 是已断开的脚本遗留的, 可按 tabId 用 `tabs_close` 清理.

Playwright 只会看到 `mie managed` tab group 中的 tab.  debugger attach 后, Chrome 会在对应 tab 显示"正在调试"横条, 这是 `chrome.debugger` 的正常行为.

managed tab 通过 `window.open` 或 `target=_blank` 弹出的新 tab 会自动进组, 对 Playwright 与 `tabs_context` 均可见.  service worker 重启后自动恢复当前分组, 不需要先调用 `tabs_context`.  将页面移出 managed 组、把组改为其它名称或解散组会释放调试连接、清空对应观测并从 Playwright 移除, 页面保持打开; 移入或改名回 `mie managed` 后重新可见.  显式指定 tabId 的 MCP 工具仍可再次操作已出组页面.

真实 E2E 已验证默认 context 的 cookie 增删查, 跨站 iframe 的 `frameLocator` 操作与 OOPIF 子 session, 以及顶层页面 `page.route` 拦截和取消拦截.  当前不支持多 context.

每个命名 profile 的 relay 默认 context 对应该 Chrome profile.  Cookie 读写/清除通过目标 tab 的 Network Cookie API 执行, 避免浏览器级 Storage 命令落入 Chrome 默认 profile.  显式 browserContextId 必须与目标 tab 原生身份一致, 不支持访问其它 context; 需要至少一个已附着 tab.

支持下载事件 (`page.waitForEvent("download")`, `suggestedFilename()`, `url()`), 底层依赖 `Page.downloadWillBegin` / `Page.downloadProgress` 事件, 文件按 Chrome 默认行为写入默认下载目录.  `download.path()` / `saveAs()` / `acceptDownloads: false` 不支持, 因为 `chrome.debugger` 不放行浏览器级下载配置, Playwright 官方扩展模式 relay 同样受限.  需要文件时可到 Chrome 默认下载目录按 `suggestedFilename()` 取文件.  连接期间用户在 managed tab 手动触发的下载也会被 Playwright 识别为该 page 的下载事件.

## P1 页面工具

- `get_page_text({tabId, maxChars?, includeFrames?})`: 按 article, main 等正文容器优先抽取主 frame 文本, 无命中回落 body.  输出 Title, URL, Source 与折叠空白后的正文, 移除 script 等非正文内容.  默认上限 50000 字符, 范围 1000..200000, 截断保留头部并注明; 头部与提示本身放不下时返回错误并要求增大上限.  includeFrames 默认 false; true 时返回含来源与逐 frame 错误的多 frame JSON, 支持同进程 iframe 和 OOPIF.  [范围与预算](openspec/specs/iframe-page-text/spec.md).
- `find({tabId, query?, role?, name?, exact?})`: query 保留 role/name/value 各字段的大小写不敏感子串匹配, role/name 可组合筛选可访问性角色和名称, exact 控制名称精确匹配.  至少提供一个查询条件, 按文档顺序最多返回 20 个 ref, 超出时提示收窄查询.  不返回坐标, ref 可交给 computer click 或 form_input.  [语义过滤规则](openspec/specs/semantic-find/spec.md).
- `form_input({tabId, backendNodeId, value})`: 支持 select 按 value 或选项文本设值, checkbox/radio 按布尔或字符串 "true"/"false" 点击切换, input/textarea 使用原生 setter, contenteditable 设置文本.  派发 input/change 事件, 重复设置相同勾选状态不触发 change.  已选中的 radio 不能取消勾选, 传 false 会报错并指引选中同组其它 radio.  支持匹配的原生控件中的公开 token 计量、token 名称和已保存 API Key 的 ID.  密码, hidden 与按标识/标签识别的凭据或验证码字段不可编辑.  结果仅给 checked/matched 布尔状态, 不回显页面值, 可用选项或页面异常原文; select 无匹配报错且不修改值.  file input 使用 set_input_files, 其它不可编辑元素不支持.  原生 setter 对部分框架或自定义组件可能不触发更新, 可用 computer click/type 继续操作.
- `set_input_files({tabId, backendNodeId, files, frameId?})`: 选择最多 10 个本地普通文件, files 必填, [] 清空.  bridge 先检查文件, extension 验证控件并核对实际文件元数据, 不主动提交表单.  [使用与事件边界](openspec/specs/file-input/spec.md).

read_page/find/form_input/set_input_files 与 computer 的 ref click 可选 frameId, 从 get_page_text(includeFrames=true) 获取 frame 身份后读取对应 AX 引用, 后续操作传同一 frameId.  导航后须重新读取引用.  [iframe/OOPIF 元素操作](openspec/specs/frame-element-actions/spec.md).

## P1 观测工具

`observation_history` 提供默认关闭的本地观测快照历史, 支持配置, 过滤分页, 重启回读和独立清理.  [本地历史说明](openspec/specs/observation-history/spec.md).

`screenshot_diagnostics` 读取或清理默认开启的本机截图诊断元数据, 支持按诊断 ID 或历史 tabId 查询.  日志区分调用超时和底层 CDP 的迟到结束, 保留 7 天, 成功/失败/未完成各最多 50 条, 不记录图片、URL 或页面内容.  [使用与保存边界](openspec/specs/p1-observability/spec.md).

- `read_console_messages({tabId, pattern?, patternMode?, onlyErrors?, limit?, clear?, includeSubSessions?})`: 读取 console 调用和未捕获异常.  pattern 默认对 level/text 分别做不区分大小写的子串匹配; onlyErrors 包含 error, assert, exception.
- `read_network_requests({tabId, urlPattern?, patternMode?, limit?, clear?, includeSubSessions?})`: 读取请求方法, URL, HTTP 状态, MIME 类型和完成/失败状态.  重定向每跳单独记录; urlPattern 为区分大小写的 URL 子串.  列表不输出 headers/body; 内部仅保留有界脱敏 headers, 不缓存请求体或响应体.  HTTP status 表示已收到响应, `finished` 仅在收到 loadingFinished 后设置; 已有 200 状态的请求仍可能为 pending, 不能仅凭响应头判定完成.
- `read_network_request({tabId, requestId, maxChars?, includeBody?, includeRequestBody?, requestBodyFormat?, sessionId?})`: 按已观测 requestId 读取最后一跳摘要、脱敏基础/ExtraInfo headers 与按需文本/JSON 响应体.  maxChars 默认 20000, includeBody 默认 true; false 时省略响应体.  includeRequestBody 默认 false, true 时另读请求体.  requestBodyFormat省略为原text模式; base64显式读取有效非文本/非multipart字节, multipart显式读取普通字段并省略文件payload.  [格式与完整性边界](openspec/specs/request-body-formats/spec.md).  未完成请求的响应体以及非文本、过期或已清理的正文显式报错; 仅请求体读取不要求请求 finished.  [详情与边界](openspec/specs/network-request-details/spec.md).

两个列表工具可显式传 patternMode=regex, 使用 RE2 搜索; 支持 inline flags, 不支持 lookaround/backreference, 编译复杂度最多 128 条指令.  模式缺省或 substring 保持字面匹配, 非法/过复杂正则在采集或 clear 前拒绝.  [本轮范围与限制](openspec/specs/p1-tools/spec.md).

两个工具都在首次读取时启用对应观测, 需先调用再触发页面操作, 不保证历史回溯.  默认只采集 tab 顶层 CDP session; includeSubSessions=true 可启用原生关联的 iframe/worker, 子条目包含 source.  详情省略 sessionId 只查根, 显式传 source.sessionId 查子关联.  service worker 来源不表示页面独占活动, [行为与边界](openspec/specs/subsession-observation/spec.md).  顶层 session 中的同进程 iframe 事件可能一并出现.  记录跨导航保留, debugger 断开, tab 关闭或扩展重启后清空.  外部 CDP client 主动 disable Runtime/Network 会中断采集, 需 debugger detach 后再次读取以重新启用.

limit 默认为 100, 范围 1..200; 过滤串长度为 1..200.  先过滤再返回最近 limit 条, 按采集顺序排列.  clear 默认为 false, true 表示读取后清空该 tab 该类全部记录, 包括过滤未命中的记录, 并继续采集, 不影响另一类缓存.

每 tab 每类缓存最多 500 条, 各文本字段最多 1024 字符并显示截断标记, console 参数最多渲染前 20 项, 不展开远程对象.  返回 `{content:string}`, content 为 JSON 文本, 含 `entries`, `dropped` (缓存淘汰数), `invalidEvents` (非法事件数), `omitted` (匹配但因 limit/输出预算省略的数量), `scope`.  content 上限为 50000 字符, 优先保留最新条目; 过滤基于已截断文本.  时间 `receivedAt` 为本地接收时的 Unix 毫秒.

非法已识别事件会在扩展 service worker 控制台输出 `Invalid observation event.` 警告, 仅含 tabId、类别、method、invalidEvents、logLimit 和 schema 错误 code/path, 不含原始事件载荷或 Zod message.  每 tab 每类缓存周期只记录前 5 次, 每条最多 5 个错误位置, omittedIssues 表示省略数量; 后续异常仍增加 invalidEvents.  clear、detach 清理或扩展重启重置对应缓存计数和日志额度.  实际遇到异常时保留这些诊断字段与浏览器/扩展版本, 再定位校验不兼容原因.

## 构建

```bash
pnpm install
pnpm build
pnpm test
```

扩展构建产物位于 `packages/extension/dist/`.  固定 extension ID 为 `lbgaeeehmhdbijkgjbeibnnbfonaafde`.

## 真实 Chrome 一次性安装

当前安装脚本支持 macOS.

1. 运行 `pnpm build`.
2. 运行 `node packages/bridge/scripts/install-native-host.mjs` 注册 `im.mie.bridge`.
3. 打开 `chrome://extensions`, 启用 Developer mode.
4. 选择 Load unpacked, 加载 `packages/extension/dist/`.
5. 保持扩展启用.  扩展会自动连接 bridge, 并在断线后重连.

安装脚本只写入当前用户的 `Google/Chrome/NativeMessagingHosts` 目录, 不修改系统级注册.

`tabs_context` 只列出 `mie managed` tab group 中的 tab.  managed tab 弹出的新 tab 会自动进组, 同样出现在 `tabs_context` 中并对 Playwright 可见.  15 秒 native-port heartbeat 是主要保活路径, 30 秒 alarm 仅作为 service worker 唤醒兜底.

## 全自动 E2E

macOS 首次运行需给 Google Chrome for Testing 授予 "本地网络" 权限.  可用 `open -a "<CFT app 路径>" "http://<本机局域网 IP>:<端口>/"` 打开一个已启动的本机 HTTP 服务地址, 等待权限弹窗并允许.  未授权时, HTTP 导航与 cookie 命令可能静默挂起, 即使访问 loopback 也受影响.  `pnpm e2e:cdp` 会先做 10 秒 HTTP 自检, 失败时提示检查这里的权限设置.

CFT 版本固定为 `152.0.7977.82`, 已缓存时直接复用, 未缓存时才下载.  升级需显式修改 `packages/e2e/src/environment.ts` 的 `CHROME_BUILD_ID`, macOS 上升级后的 app bundle 需重新授予 "本地网络" 权限.  仍可通过 `CHROME_BIN` 指定可执行文件.

```bash
pnpm e2e
pnpm e2e:p1
pnpm e2e:observability
pnpm e2e:cdp
```

命令会准备并缓存 Chrome for Testing, 因为当前 Google Chrome 正式版不允许 `--load-extension`.  随后创建独立临时 `user-data-dir`, 临时 HOME, 临时 TMPDIR 和 profile 内本次专用的 `NativeMessagingHosts` manifest.  Chrome 以 `--load-extension`, `--no-first-run`, `--silent-debugger-extension-api` 与用于本地静态 fixture 的 `--allow-file-access-from-files` 启动.  `pnpm e2e` 验证 socket P0, `pnpm e2e:p1` 验证正文抽取、find 与表单设值的 socket 链路, `pnpm e2e:observability` 验证日志/异常/网络摘要, 过滤/清空/隔离和有界缓存, `pnpm e2e:cdp` 使用真实 `playwright-core` 验证 CDP relay、token、单 client 与交叉 tab 事件.

隔离测试环境关闭 `HttpsUpgrades` 与 `HttpsFirstBalancedModeAutoEnable`, 避免本地 HTTP fixture 首次导航先尝试 HTTPS 再回退.  fixture server 输出连接和请求日志, 可用于核对首个连接是否直接发送 HTTP 请求.

隔离 profile 使用 `--use-mock-keychain` 提供测试密钥, 不触碰用户 Keychain, 避免取 cookie 加密密钥时的系统授权等待阻塞 cookie 与 HTTP 请求.

测试 profile 显式开启 Developer mode, 满足 UNPACKED 扩展的 reload 条件.  仅用 --load-extension 首次加载并不保证后续 reload 可用; Chrome 可能以 unsupportedDeveloperExtension 禁用扩展.  [测试环境说明](openspec/specs/e2e-environment/spec.md).

测试 profile 的默认下载目录为本次临时目录内的 `downloads/`, 下载产物随环境清理.

环境命令也可以单独运行.

```bash
pnpm --filter @mie/e2e env:start
pnpm --filter @mie/e2e env:clean
```

`env:start` 输出的 JSON 包含 `pid`, `socketPath` 与 `cdpEndpointPath`.

清理逻辑会核对 owner token, 临时目录前缀和 Chrome 的完整 `--user-data-dir` 参数.  只会终止本次启动的精确 PID, 并删除本次临时资源.
