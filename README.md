# monkeys.im Extension (MIE)

[简体中文](README.zh-CN.md)

Think of MIE as an open, extended take on the browser plugins for ChatGPT and Claude Code. Built to be agent-native, MIE gives any agent that supports local MCP servers access to the Chrome profiles you already use. Ask your agent to find a button, fill out a form, take a screenshot, or inspect a failed network request. It can also compare the same page across two signed-in accounts in one conversation.

Every LLM + agent that's tried it gives it a thumbs-up.

## Connect your agent

This repository contains the Chrome extension and the local bridge. The companion MCP server, `mie-mcp`, exposes the browser tools over stdio to clients such as OpenCode, Antigravity, Kimi Code, and ZCode. For installation options, see the [MCP server setup guide](https://github.com/tianlingtech/mie-mcp).

If you build from source, add a server named `mie` to your client and give it the absolute path to your built entry point. For clients that use `mcpServers`, the configuration looks like this:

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

## Use two accounts in one conversation

> Open the test site's home page in work, then open the same URL in guest. Which navigation buttons do you see in each?

Enable MIE in two Chrome profiles and name them `work` and `guest` in the extension options. Keep the work account signed in and the guest profile signed out. Each tool call can select a profile by name, so the agent can compare what a member and a visitor see. Each profile keeps its own sign-in state. [Multi-profile guide](docs/multi-profile.md)

## Build from source on macOS

You'll need Google Chrome, Node.js 22 or later, npm, and pnpm 10.21.0. Clone both repositories into the same parent directory. Use the local directory name `mie` so the MCP server can resolve its shared dependency.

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

1. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `mie/packages/extension/dist/`. In the extension options, check that the native bridge is connected. You can keep the default profile name, `default`.
2. Configure your agent with the built MCP entry point as shown above, reload its configuration, and ask it to list the online Chrome profiles using MIE. Look for `default` or the name you chose.
3. Ask the agent to open `https://example.com` in a new tab in that profile, read the page title, and close the tab. A reply of `Example Domain` verifies the connection all the way to Chrome.

If tools appear but the profile is offline, check that MIE is enabled in that profile and inspect the connection status in its options. The native host registration records the paths to Node and the bridge build. Rerun the registration script if either moves. If you move the MCP server build, update its path in your client configuration.

From `mie/`, use `pnpm typecheck` and `pnpm test` during development. Run `pnpm e2e` for Chrome integration tests or `pnpm e2e:cdp` for Playwright connection tests. Both use an isolated Chrome for Testing profile. [Test environment](openspec/specs/e2e-environment/spec.md)

Page text, screenshots, and network responses can contain information visible to the signed-in account. Choose a profile appropriate for the task and use it only on pages you have permission to operate. The local Playwright CDP endpoint grants browser debugging access. Keep its access token on your machine. [Browser tools and permissions](docs/browser-tools.md)

## License

MIE is distributed under the [MIT License](LICENSE). Third-party dependencies retain their respective licenses.
