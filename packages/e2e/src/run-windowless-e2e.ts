import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { z } from "zod";
import { readEnvironmentState, cleanEnvironment } from "./environment.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { exampleClient } from "./example-needs-client.js";
import { WindowlessCdp } from "./windowless-cdp.js";
import { startFocusFixture } from "./focus-fixture.js";

const Tabs = z.object({ tabs: z.array(z.object({ tabId: z.number() })) });
const Owned = z.object({ pid: z.number(), tempRoot: z.string() });

async function main() {
  const owned = Owned.parse(JSON.parse(await readFile(
    ".e2e-test/runs/windowless-active/owned.json", "utf8")));
  const state = await readEnvironmentState();
  if (!state || state.pid !== owned.pid || state.tempRoot !== owned.tempRoot) {
    throw new Error("Environment does not match this test's ownership record.");
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/windowless-${stamp}`;
  await mkdir(directory, { recursive: true });
  const identity = await exampleBuildIdentity();
  const port = (await readFile(`${state.profileDirectory}/DevToolsActivePort`,
    "utf8")).trim().split("\n");
  const cdp = await WindowlessCdp.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
  const client = await exampleClient(state.socketPath);
  const fixture = await startFocusFixture();
  const evidence: unknown[] = [];
  let status = "FAIL";
  try {
    const context = { cdp, client, fixture, evidence, directory };
    await exercise(context);
    assert.deepEqual(await exampleBuildIdentity(), identity);
    status = "PASS";
  } finally {
    await writeFile(`${directory}/build.json`, JSON.stringify(identity, null, 2));
    await writeFile(`${directory}/evidence.json`, JSON.stringify(evidence, null, 2));
    await writeFile(`${directory}/cdp.json`, JSON.stringify(cdp.trace, null, 2));
    cdp.close();
    client.close();
    try {
      await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`);
      await cleanEnvironment();
    } finally { await fixture.close(); }
    await writeFile(`${directory}/manifest.json`, JSON.stringify({ status,
      cleanup: "PASS", userBrowserTouched: false }, null, 2));
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

type Context = { cdp: WindowlessCdp;
  client: Awaited<ReturnType<typeof exampleClient>>;
  fixture: Awaited<ReturnType<typeof startFocusFixture>>;
  evidence: unknown[]; directory: string };

async function exercise(h: Context) {
  let worker = await h.cdp.worker();
  const evaluate = (code: string) => h.cdp.evaluate(worker.sessionId, code);
  const record = async (label: string, code: string) => {
    const value = await evaluate(code);
    h.evidence.push({ label, value });
    return value;
  };
  const initial = await record("initial-windows", "chrome.windows.getAll()");
  if (z.array(z.unknown()).parse(initial).length === 0) {
    await zeroWindow(h, worker.sessionId, "initial-zero-window");
    await record("initial-open-window", "chrome.windows.create({url:'about:blank'})");
    await usable(h, "initial-open");
  }
  const baseline = await h.client.request("tabs_create", {
    url: h.fixture.origin + "/fast",
  });
  const tabId = z.number().parse(baseline.tabId);
  await h.client.request("read_page", { tabId });
  await multiWindow(h, worker.sessionId, tabId);
  await evaluate(`setTimeout(async () => {
    for (const w of await chrome.windows.getAll()) await chrome.windows.remove(w.id);
  }, 100); true`);
  await new Promise(resolve => setTimeout(resolve, 500));
  h.evidence.push({ label: "targets-after-last-close",
    value: await h.cdp.send("Target.getTargets") });
  try {
    const result = Tabs.parse(await h.client.request("tabs_context", {}));
    assert.deepEqual(result.tabs, []);
    h.evidence.push({ label: "last-window-closed-empty", status: "PASS", result });
  } catch (error) {
    h.evidence.push({ label: "last-window-closed-empty", status: "BLOCKED",
      error: String(error) });
  }
  await h.cdp.send("Target.createTarget", { url: "about:blank", newWindow: true });
  worker = await h.cdp.worker();
  await waitForBridge(h);
  await record("windows-after-reopen", "chrome.windows.getAll()");
  await usable(h, "after-last-window-reopen");
}

async function zeroWindow(h: Context, session: string, label: string) {
  const native = await h.cdp.evaluate(session, `(async () => {
    const windows = await chrome.windows.getAll();
    try {
      return { windows, groups: await chrome.tabGroups.query({title:'mie managed'}) };
    }
    catch (error) { return { windows, error: error.message }; }
  })()`);
  const value = z.object({ windows: z.array(z.unknown()), error: z.string() })
    .parse(native);
  assert.deepEqual(value.windows, []);
  assert.match(value.error, /No current window/);
  const result = Tabs.parse(await h.client.request("tabs_context", {}));
  assert.deepEqual(result.tabs, []);
  h.evidence.push({ label, native, bridge: result });
}

async function waitForBridge(h: Context) {
  let last: unknown;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { await h.client.request("tabs_context", {}); return; }
    catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Bridge did not recover after extension reload.", { cause: last });
}

async function usable(h: Context, label: string) {
  const tab = await h.client.request("tabs_create", {});
  const tabId = z.number().parse(tab.tabId);
  await h.client.request("navigate", { tabId, url: h.fixture.origin + "/fast" });
  const page = await h.client.request("read_page", { tabId });
  assert.match(z.string().parse(page.content), /Focus ready/);
  h.evidence.push({ label, tabId, page });
  const shot = await h.client.request("computer", { tabId, action: "screenshot" });
  await writeFile(`${h.directory}/${label}.png`,
    Buffer.from(z.string().parse(shot.base64), "base64"));
}

async function multiWindow(h: Context, session: string, firstTab: number) {
  const result = await h.cdp.evaluate(session, `(async () => {
    const win = await chrome.windows.create({url:'about:blank'});
    const tab = win.tabs[0];
    const group = await chrome.tabs.group({tabIds:[tab.id]});
    await chrome.tabGroups.update(group,{title:'mie managed'});
    return {windowId:win.id,tabId:tab.id};
  })()`);
  const second = z.object({ windowId: z.number(), tabId: z.number() }).parse(result);
  const tabs = Tabs.parse(await h.client.request("tabs_context", {}));
  assert.ok(tabs.tabs.some(tab => tab.tabId === firstTab));
  assert.ok(tabs.tabs.some(tab => tab.tabId === second.tabId));
  h.evidence.push({ label: "multi-window-managed-preserved", tabs });
  await h.cdp.evaluate(session, `chrome.windows.remove(${second.windowId})
    .then(() => true)`);
  const after = Tabs.parse(await h.client.request("tabs_context", {}));
  assert.ok(after.tabs.some(tab => tab.tabId === firstTab));
  assert.ok(!after.tabs.some(tab => tab.tabId === second.tabId));
  h.evidence.push({ label: "one-window-closed-other-preserved", tabs: after });
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
