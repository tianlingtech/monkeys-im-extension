import { execFile } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { readEnvironmentState, type EnvironmentState } from "./environment.js";
import { launchBackgroundChrome } from "./background-chrome.js";
import { SocketClient } from "./socket-client.js";
import { assertSameEnvironment } from "./environment-ownership.js";

export async function restartOwned(state: EnvironmentState) {
  const recorded = await readEnvironmentState();
  if (!recorded) throw new Error("Owned restart state is missing.");
  assertSameEnvironment(state, recorded);
  const token = (await readFile(`${state.tempRoot}/.mie-e2e-owner`, "utf8")).trim();
  const command = await promisify(execFile)("ps", ["-p", String(state.pid),
    "-o", "command="]);
  if (recorded?.pid !== state.pid || token !== state.ownerToken
    || !command.stdout.includes(`--user-data-dir=${state.profileDirectory}`)) {
    throw new Error("Restart ownership validation failed.");
  }
  process.kill(state.pid, "SIGTERM");
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try { process.kill(state.pid, 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      return await launch(state);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Owned Chrome did not stop for restart.");
}

async function launch(state: EnvironmentState) {
  const extension = resolve("packages/extension/dist");
  const logPath = `${state.tempRoot}/chrome.log`;
  closeSync(openSync(logPath, "a", 0o600));
  const pid = await launchBackgroundChrome({ chromePath: state.chromePath,
    args: [`--user-data-dir=${state.profileDirectory}`,
      `--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
      "--no-first-run", "--no-default-browser-check", "--disable-sync",
      "--disable-background-networking", "--use-mock-keychain",
      "--silent-debugger-extension-api", "--remote-debugging-port=0",
      "--window-size=1280,800", "about:blank"],
    env: { HOME: `${state.tempRoot}/home`, TMPDIR: `${state.tempRoot}/tmp` },
    logPath });
  const next = { ...state, pid };
  await writeFile("packages/e2e/.state/environment.json", JSON.stringify(next));
  const deadline = Date.now() + 30_000;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const client = await SocketClient.connect(next.socketPath);
      client.close();
      return next;
    } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Restarted bridge unavailable.", { cause: last });
}
