# monkeys.im Extension (MIE)

MIE 让支持 MCP 的 AI agent 操作你日常使用的 Chrome.  你可以用自己的话让 agent 打开网页, 查找按钮, 填写表单, 截图, 或检查一次失败的网络请求.  浏览器沿用所选 Chrome profile 的登录状态.

## 接入你常用的 agent

只要 agent 支持启动本地 stdio MCP 服务, 就可以通过配套的 `mie-mcp` 接入.  你可以在 OpenCode, Antigravity, Kimi Code, ZCode 或其他支持该协议的客户端中配置同一个服务.  客户端负责理解你的任务, MIE 在你选定的浏览器环境里执行操作.

本仓库提供 Chrome 扩展和本机桥接程序.  构建完成后, 在客户端添加一个名为 `mie` 的 MCP 服务, 启动命令为 `node`, 唯一参数为 `mie-mcp/dist/index.js` 的绝对路径.  使用 `mcpServers` 配置格式的客户端可参考下例.  [MCP 服务与接入说明](https://github.com/tianlingtech/mie-mcp)

```json
{
  "mcpServers": {
    "mie": {
      "command": "node",
      "args": ["/absolute/path/to/mie-mcp/dist/index.js"]
    }
  }
}
```

## 在同一会话里使用多个账号

> 用 work 打开测试站的首页, 再用 guest 打开同一网址.  分别告诉我导航栏里有哪些按钮.

在两个 Chrome profile 中分别启用扩展, 到扩展选项页将它们命名为 `work` 和 `guest`.  工作账号可以保持登录, 访客 profile 可以保持退出.  Agent 每次调用工具都能指定 profile, 因此一次对话就能比较两边的页面.  名称只是标签, 登录状态取决于对应的 Chrome profile.  [多 profile 使用说明](docs/multi-profile.md)

## 与 ChatGPT 和 Claude Code 的 Chrome 扩展相比

| 你平时怎样工作 | 可以怎样接入 Chrome |
| --- | --- |
| 使用自己选择的 MCP agent, 或需要在一次任务里比较两个账号 | MIE 把浏览器工具提供给 MCP 客户端, 每次调用可按名称选择 profile.  写自动化测试时也可以用 Playwright 连接本机浏览器. |
| 已经在 ChatGPT 中讨论一个问题, 想让它继续处理打开的网页 | ChatGPT 的 Chrome 扩展可以把现有标签页和登录状态带入 ChatGPT 的任务.  [OpenAI 官方说明](https://help.openai.com/en/articles/20001277-using-the-built-in-browser-in-the-chatgpt-desktop-app) |
| 在 Claude Code 里改代码, 想直接打开网页检查结果 | Claude Code 可以连接 Claude in Chrome, 操作网页, 读取控制台错误和页面状态, 接着在同一编码会话里修复问题.  [Anthropic 官方说明](https://code.claude.com/docs/en/chrome) |

## 从源码构建并验证连接

准备 Google Chrome, Node.js 22 或更高版本, npm 和 pnpm 10.21.0.  以下完整安装流程适用于 macOS.  从同一个工作目录克隆两个项目, 将本仓库的本地目录命名为 `mie`, 以匹配 MCP 服务的本地依赖路径.

```sh
git clone https://github.com/tianlingtech/monkeys-im-extension.git mie
git clone https://github.com/tianlingtech/mie-mcp.git
cd mie
pnpm install --frozen-lockfile
pnpm build
node packages/bridge/scripts/install-native-host.mjs
cd ../mie-mcp
npm ci
npm run build
```

1. 在 Chrome 打开 `chrome://extensions`, 启用开发者模式, 选择「加载已解压的扩展程序」并打开 `mie/packages/extension/dist/`.  在扩展选项页确认本机桥接程序已连接.  首次使用保留默认 profile 名称 `default` 即可.
2. 在 agent 中配置上面的 MCP 服务, 路径指向刚构建的入口.  重新加载客户端配置后, 对它说: "用 MIE 列出在线的 Chrome profile."  返回结果应包含 `default` 或你设置的名称.
3. 接着说: "用这个 profile 新开一个标签页访问 https://example.com, 读出页面标题, 然后关闭刚打开的标签页."  能读到 `Example Domain` 即验证了从 agent 到真实 Chrome 的连接.

如果 agent 能列出工具却找不到在线 profile, 先检查目标 Chrome profile 是否启用了扩展, 再检查扩展选项页显示的连接状态.  桥接程序的注册脚本记录了 Node 和构建产物的绝对路径, 移动目录或更换 Node 安装位置后需要重新运行.  移动 MCP 服务目录也需更新客户端配置.

开发时在 `mie/` 运行 `pnpm typecheck` 和 `pnpm test`.  真实 Chrome 集成测试可用 `pnpm e2e`, Playwright 连接测试可用 `pnpm e2e:cdp`.  测试使用独立的 Chrome for Testing profile.  [测试环境说明](openspec/specs/e2e-environment/spec.md)

**页面数据和权限.** 发给 agent 的页面正文, 截图或网络响应可能包含当前账号能看到的信息.  请按任务选择合适的 profile, 只在授权页面上操作.  Playwright 的本机 CDP 端点具有浏览器调试权限, 其访问令牌应留在本机.  [浏览器工具与权限边界](docs/browser-tools.md)

## 许可证

本项目采用 [MIT 许可证](LICENSE).  第三方依赖遵循各自的许可证.
