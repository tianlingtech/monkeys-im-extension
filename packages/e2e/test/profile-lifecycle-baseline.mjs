import assert from "node:assert/strict";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, copyFile, access, readdir } from "node:fs/promises";
import { startEnvironment, cleanEnvironment, readEnvironmentState }
  from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { exampleClient } from "../dist/example-needs-client.js";
import { diagnosticCdp } from "../dist/browser-failure-observer.js";
import { SocketHelloFrameSchema, SocketToolResponseFrameSchema }
  from "../../tool-defs/dist/socket-protocol.js";

assert.deepEqual(process.argv.slice(2), ["--reproduce-current-build"]);
const before = await exampleBuildIdentity();
const directory = ".e2e-test/runs/profile-lifecycle-baseline-" +
  new Date().toISOString().replace(/[:.]/g, "-");
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
const events = [];
let state, client, native;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function bridgeProbe(request) {
  const startedAt = Date.now();
  return await new Promise(resolve => {
    const socket = net.createConnection(state.socketPath);
    let buffer = "", hello, finished = false;
    const done = value => {
      if (finished) return;
      finished = true; clearTimeout(timer); socket.destroy();
      resolve({ startedAt, finishedAt: Date.now(), hello, ...value });
    };
    const timer = setTimeout(() => done({ error: "Probe response timeout" }),
      request ? 10000 : 1000);
    socket.setEncoding("utf8");
    socket.once("error", error => done({ error: String(error), code: error.code }));
    socket.once("end", () => done({ error: "Socket ended before expected response" }));
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 65536) return done({ error: "Probe response too large" });
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        try {
          if (!hello) {
            hello = SocketHelloFrameSchema.parse(JSON.parse(line));
            if (!request) return done({ online: true });
            socket.write(JSON.stringify(request) + "\n");
          } else {
            const response = SocketToolResponseFrameSchema.parse(JSON.parse(line));
            assert.equal(response.id, request.id);
            return done({ response });
          }
        } catch (error) { return done({ error: String(error) }); }
      }
    });
  });
}

async function inventory(worker) {
  return await native.evaluate(worker, `(async () => ({
    version:chrome.runtime.getManifest().version,
    tabs:(await chrome.tabs.query({})).map(tab=>({id:tab.id,windowId:tab.windowId,
      url:tab.url,groupId:tab.groupId,active:tab.active})),
    windows:(await chrome.windows.getAll()).map(win=>({id:win.id,type:win.type}))
  }))()`);
}

async function registrySnapshot() {
  const root = `${state.tempRoot}/home/.config/mie/profiles`;
  try {
    const files = (await readdir(root)).filter(name => name.endsWith(".json"));
    const records = [];
    for (const file of files) records.push(JSON.parse(await readFile(`${root}/${file}`, "utf8")));
    return { root, records };
  } catch (error) {
    if (error.code === "ENOENT") return { root, absent: true };
    throw error;
  }
}

try {
  state = await startEnvironment();
  await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
  client = await exampleClient(state.socketPath); native = await diagnosticCdp(state);
  const worker = await native.worker();
  const initial = await inventory(worker.sessionId);
  assert.equal(initial.version, "0.7.0");
  assert.ok(initial.tabs.length > 0);
  const sessionId = randomUUID();
  const first = await client.request("tabs_create", { sessionId });
  const controlClose = await client.request("tabs_close", { tabIds: [first.tabId], sessionId });
  const controlManaged = await client.request("tabs_context", {});
  const controlAll = await inventory(worker.sessionId);
  assert.deepEqual(controlManaged.tabs, []);
  assert.ok(controlAll.tabs.length > 0);
  events.push({ phase: "nonmanaged-remains-control", initial, controlClose,
    managed: controlManaged, browser: controlAll, bridge: await bridgeProbe() });
  const last = await client.request("tabs_create", { sessionId });
  const all = await inventory(worker.sessionId);
  const remove = all.tabs.filter(tab => tab.id !== last.tabId).map(tab => tab.id);
  assert.ok(remove.every(id => initial.tabs.some(tab => tab.id === id)));
  await native.evaluate(worker.sessionId,
    `chrome.tabs.remove(${JSON.stringify(remove)}).then(()=>true)`);
  const lastAll = await inventory(worker.sessionId);
  const lastManaged = await client.request("tabs_context", {});
  assert.deepEqual(lastAll.tabs.map(tab => tab.id), [last.tabId]);
  assert.equal(lastAll.windows.length, 1);
  assert.deepEqual(lastManaged.tabs.map(tab => tab.tabId), [last.tabId]);
  events.push({ phase: "verified-only-browser-tab", browser: lastAll,
    managed: lastManaged, registry: await registrySnapshot(), bridge: await bridgeProbe() });
  await native.send("Target.detachFromTarget", { sessionId: worker.sessionId });
  native.close(); native = undefined; client.close(); client = undefined;
  events.push({ phase: "native-observers-detached", at: Date.now() });
  const close = await bridgeProbe({ id: randomUUID(), type: "tool_request",
    tool: "tabs_close", args: { tabIds: [last.tabId], sessionId }, timeout_ms: 8000 });
  events.push({ phase: "single-final-close", toolCalls: 1, result: close });
  for (const pause of [250, 750, 1500, 2500]) {
    await delay(pause);
    events.push({ phase: "after-close-probe", bridge: await bridgeProbe(),
      registry: await registrySnapshot(), at: Date.now() });
  }
  try {
    native = await diagnosticCdp(state);
    events.push({ phase: "post-probe-native-targets", at: Date.now(),
      targets: await native.send("Target.getTargets") });
  } catch (error) {
    events.push({ phase: "post-probe-native-unavailable", error: String(error) });
  }
} catch (error) {
  events.push({ phase: "baseline-error", error: error.stack ?? String(error) });
  process.exitCode = 1;
} finally {
  native?.close(); client?.close();
  let cleanup = "NOT_CREATED";
  let evidence = "PASS";
  if (state) {
    try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
    catch (error) {
      evidence = "FAIL"; process.exitCode = 1;
      events.push({ phase: "log-copy-error", error: String(error) });
    }
    try {
      await cleanEnvironment(state);
      assert.equal(await readEnvironmentState(), undefined);
      await assert.rejects(access(state.tempRoot), { code: "ENOENT" });
      assert.throws(() => process.kill(state.pid, 0), { code: "ESRCH" });
      cleanup = "PASS";
    } catch (error) {
      cleanup = "FAIL"; process.exitCode = 1;
      events.push({ phase: "cleanup-error", error: String(error) });
    }
  }
  let freshness = false;
  try { freshness = JSON.stringify(before) === JSON.stringify(await exampleBuildIdentity()); }
  catch (error) { events.push({ phase: "freshness-error", error: String(error) }); }
  if (!freshness) process.exitCode = 1;
  try { await writeFile(`${directory}/events.json`, JSON.stringify(events, null, 2)); }
  catch (error) {
    evidence = "FAIL";
    process.exitCode = 1;
    events.push({ phase: "evidence-write-error", error: String(error) });
  }
  await writeFile(`${directory}/manifest.json`, JSON.stringify({ cleanup, evidence, freshness,
    automaticCloseRetry: false, builtProducts: false,
    conclusion: "Inspect events; offline is not assumed from managed tabs alone",
  }, null, 2));
  process.stdout.write(JSON.stringify({ directory, cleanup, freshness,
    phases: events.map(row => ({ phase: row.phase, bridge: row.bridge,
      result: row.result, error: row.error, targets: row.targets })) }) + "\n");
}
