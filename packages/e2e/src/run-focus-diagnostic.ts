import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, readCdpEndpoint,
  type EnvironmentState } from "./environment.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { exampleClient } from "./example-needs-client.js";
import { startFocusFixture } from "./focus-fixture.js";
import { FocusObserver } from "./focus-observer.js";
import { FocusCases } from "./focus-cases.js";
import type { SocketClient } from "./socket-client.js";

async function save(directory: string, file: string, data: unknown) {
  await writeFile(`${directory}/${file}`, JSON.stringify(data, null, 2));
}

async function runCases(h: FocusCases, directory: string) {
  const cases = [false, true].flatMap(pending =>
    ["read_page", "read_network_requests", "navigate"].map(tool => {
      const name = `${pending ? "pending" : "blank"}-${tool}`;
      return { name, run: () => h.firstTool(name, tool, pending) };
    }));
  const all = [...cases,
    { name: "concurrent-first-tools", run: () => h.concurrent() },
    { name: "slow-commit", run: () => h.slowCommit() }];
  const results = [];
  for (const test of all) {
    h.evidence.length = 0;
    try {
      await test.run();
      results.push({ name: test.name, status: "PASS" });
    } catch (error) {
      results.push({ name: test.name, status: "FAIL", detail: String(error) });
      process.exitCode = 1;
    }
    await save(directory, `${test.name}.json`, h.evidence);
    process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
    if (results.at(-1)?.status === "FAIL") break;
  }
  return results;
}

async function cleanup(
  state: EnvironmentState | undefined, client: SocketClient | undefined,
  observer: FocusObserver | undefined, directory: string,
) {
  try {
    observer?.close();
    client?.close();
    if (state) {
      await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`);
    }
  } finally {
    if (state) await cleanEnvironment();
  }
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/focus-diagnostic-${stamp}`;
  await mkdir(directory, { recursive: true });
  const before = await exampleBuildIdentity();
  await save(directory, "build.json", before);
  const fixture = await startFocusFixture();
  let state: EnvironmentState | undefined;
  let client: SocketClient | undefined;
  let observer: FocusObserver | undefined;
  try {
    state = await startEnvironment();
    client = await exampleClient(state.socketPath);
    observer = await FocusObserver.connect((await readCdpEndpoint(
      state.cdpEndpointPath)).wsEndpoint);
    const control = await observer.prepare();
    const h = new FocusCases(client, observer, fixture);
    const results = await runCases(h, directory);
    await save(directory, "observed-events.json",
      await observer.evaluate("window.focusDiagnostic.events"));
    await save(directory, "cdp-transcript.json", observer.trace);
    await save(directory, "http-audit.json", fixture.requests);
    const screenshot = await client.request("computer", {
      action: "screenshot", tabId: h.tabs.at(-1),
    });
    await writeFile(`${directory}/final.png`,
      Buffer.from(z.string().parse(screenshot.base64), "base64"));
    await client.request("tabs_close", { tabIds: [...h.tabs, control] });
    const after = await exampleBuildIdentity();
    await save(directory, "manifest.json", { results, productAcceptance: false,
      focusTimeoutReproduced: results.some(r => r.detail?.includes("FocusEmulation")),
      freshness: JSON.stringify(before) === JSON.stringify(after),
      pendingUrlSource: "chrome.tabs.get via isolated extension control page",
      observerAutoAttach: false, userBrowserTouched: false });
  } finally {
    try { await cleanup(state, client, observer, directory); }
    finally { await fixture.close(); }
    await save(directory, "cleanup.json", { status: "PASS" });
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
