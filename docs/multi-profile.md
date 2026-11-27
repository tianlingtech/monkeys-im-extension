# 多 Chrome profile

MIE 支持一个 mie-mcp 同时操作多个独立 Chrome profile.  单 profile 不需要配置, 名称默认为 `default`, 旧工具调用省略 `profile` 时仍只操作它.

在每个需要使用的 Chrome profile 中加载 MIE.  首个连接的配置使用 `default`.  其它配置首次连接遇到默认名已被占用时会自动取得独立名称, 例如 `profile-a1b2c3d4`, 重启后保留.  对于旧版已保存的 `default`, bridge 0.1.2 起能识别占用名称的是另一个配置, 扩展也会自动改名.  同一 UUID 的旧进程尚未退出时, 扩展保留原名重试.

右键工具栏中的 MIE 图标, 选择"选项"查看实际名称和连接状态.  可以把名称改为 `work` 或 `guest` 等容易识别的名字.  保存后会重新连接.  名称限 1-48 位小写字母、数字、下划线或短横线, 首位为字母或数字.  手动保存的名称(包括 `default`)与其它在线配置重名时会提示冲突, 原连接继续工作.

账号登录状态由 Chrome profile 自身保存, MIE 不因 profile 命名或切换自动复制或清除 cookie.  `profile-no-login` 只是名称, 不强制游客状态.  请创建独立 Chrome profile, 不要复制完整 profile 目录, 因为复制会同时复制扩展保存的身份 UUID.

通过 relay 显式调用 Playwright context 的 Cookie API 时, 增删查限定该 relay 所属 profile, 包括过滤清除和全部清除.  扩展将 Storage.getCookies/setCookies/clearCookies 映射为目标 tab 的 Network.getAllCookies/setCookies/clearBrowserCookies, 不依赖进程默认 context, 也不在失败后回退.  显式 browserContextId 只接受该 tab 实际身份, 无法核实或不一致时拒绝; 子 session 的 Storage Cookie 命令拒绝, 未附着 tab 时也不执行 Cookie 操作.  这是既有 CDP 能力的目标隔离修复, 不改变 cookies_list 的凭据脱敏边界.

MCP 的 `profiles_list {}` 返回当前在线 profile 的名称、稳定 UUID 与连接实例身份.  浏览器工具均支持可选 `profile`, 例如:

```json
{"profile":"profile1"}
```

0.8.0 起, MCP 提供 `profiles_launch({profile, timeoutMs?})` 启动离线 profile, 默认等待 10 秒, 最多 60 秒.  启动必须有明确的本机 `MIE_PROFILE_LAUNCH_CONFIG` 映射, MIE 名称不是 Chrome 的 profile 目录名.  已在线时幂等返回, 新启动必须通过身份校验.  启动超时不会关闭浏览器, 也不会重放之前结果未知的操作, 应重新检查 `profiles_list`.  具体配置见 mie-mcp 的 profile launch 文档.

扩展 0.8.0 起, `tabs_close` 在本次操作将移除整个 profile 的全部 tab 时先创建一个非受管 `about:blank` tab, 让最后一个窗口保持打开.  保留页不会出现在 `tabs_context` 中, 不归属任何 agent, 不参与 `mineOnly` 清理.  已有其它受管或非受管 tab 时不会创建保留页.  创建失败则不继续关闭, 关闭失败仍如实报错.  外部用户操作或浏览器退出仍可能造成竞态, `SENT_LINK_LOST` 不代表关闭已成功; 恢复连接后用 `tabs_context` 与关闭审计核实, 不盲目重试.

上例作为 `tabs_context` 的参数列出 profile1 的 managed 标签页.  后续 `read_page`, `computer`, `navigate` 等操作仍传相同 `profile`, 并使用这个 profile 返回的 tabId/ref.  省略时固定选择 `default`, 不存在全局当前 profile.  default 离线不会转到其它账号.  不同 agent 可以并发指定不同名称.

改名保留 UUID 和网站状态, 但会断开旧 native 连接并创建新实例.  旧名称不再指向该 profile, 已发送操作结果可能未知, 不自动重放.  重启后名称和 UUID 保持, instanceId 更新.  重新查询标签页和引用后再操作.

发现目录默认为 `~/.config/mie/profiles`, 可用 `MIE_PROFILE_REGISTRY_DIR` 为 bridge 和 MCP 同时指定绝对路径.  记录仅含本机连接元数据, 文件权限 0600、目录 0700.  MCP 用 hello 校验存活和身份, 不以记录存在认定在线.  socket/hello 不匹配明确失败.

default 保留 `$TMPDIR/mie-bridge/<uid>/bridge.sock` 和同目录 `cdp.json`.  命名 profile 使用 `/tmp/mie-<uid>-profiles/<UUID>/bridge.sock` 和同目录 `cdp.json`, 防止较长用户路径超出 Unix socket 限制.  每个 CDP endpoint 只连接自己的 profile, token 不在 profiles_list 输出中.  `MIE_BRIDGE_SOCKET` 仅覆盖 MCP 的 default 连接, 不选择其它名称也不改变发现根目录.

没有 default 发现记录时, MCP 可尝试原 default socket.  老 bridge 的无身份 hello 只作为 legacy default 接受, 不在 profiles_list 伪造 UUID.  存在 default 记录但它离线或身份不符时, 不回退到其它路径.  新功能要求 shared/bridge/extension/MCP 一起更新到 tool-defs 0.16.0, 并在各 Chrome profile 中 Reload MIE.

密码文件授权也按 profile 匹配.  旧 grant 省略 profile 时只适用于 default, 其它名称必须显式写入 grant 的 profile 字段.  名称、文件、origin 和 pathname 都必须匹配, 不能把 default 的授权用于同站点的另一个账号.  详见[密码文件输入](password-file-input.md).

本次验收使用三个隔离的 Chrome for Testing profile 和本地拦截的假账号页面, 通过真实 stdio MCP 与 MIE relay 验证账号 A/B/Guest 隔离、并行操作、重名提示、改名、重启及默认离线行为.  不使用实际平台账号, 不证明平台自身允许多账号登录.  测试结束清理自建浏览器、临时 profile 和注册记录.
