import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, copyFile, access } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "../../../../mie-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport, getDefaultEnvironment }
  from "../../../../mie-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import { startEnvironment, cleanEnvironment, readEnvironmentState } from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { diagnosticCdp } from "../dist/browser-failure-observer.js";
import { viewportFixture } from "./screenshot-viewport-fixture.mjs";
import { pageMetrics, nativeComparison } from "./screenshot-viewport-observer.mjs";

assert.deepEqual(process.argv.slice(2), ["--single-bounded-matrix"]);
const directory = resolve(".e2e-test/runs/screenshot-viewport-transition-" +
  new Date().toISOString().replace(/[:.]/g, "-"));
await mkdir(directory, { recursive: true });
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
async function identity() {
  const additional = [];
  for (const path of ["packages/extension/dist/manifest.json", "../mie-mcp/dist/index.js"]) {
    additional.push({ path, sha256: hash(await readFile(path)) });
  }
  return { ...await exampleBuildIdentity(), additional };
}
const before = await identity();
await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
const calls = [], steps = [], errors = [], stderr = [], tabs = new Set();
let state, fixture, native, worker, client, transport;
let screenshotFailure = false;

async function call(name, args = {}) {
  const record = { name, args, startedAt: Date.now() }; calls.push(record);
  try {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 30000 });
    record.finishedAt = Date.now(); record.elapsedMs = record.finishedAt - record.startedAt;
    record.result = { ...result, content: result.content.map(item => item.type === "image"
      ? { type: "image", mimeType: item.mimeType, sha256: hash(Buffer.from(item.data, "base64")) }
      : item) };
    return result;
  } catch (error) {
    record.finishedAt = Date.now(); record.error = String(error); throw error;
  } finally { await writeFile(`${directory}/calls.json`, JSON.stringify(calls, null, 2)); }
}
function unpack(result) {
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const payload = result.structuredContent ?? JSON.parse(result.content.find(row => row.type === "text").text);
  return typeof payload.content === "string" ? JSON.parse(payload.content) : payload;
}
async function js(tabId, code) {
  return unpack(await call("javascript_exec", { tabId, expectedOrigin: fixture.origin,
    allowUnsafe: true, code })).value;
}
async function create() {
  const tabId = unpack(await call("tabs_create", { url: fixture.origin, captureNetwork: true })).tabId;
  assert.equal(typeof tabId, "number"); tabs.add(tabId);
  unpack(await call("wait_for", { tabId, state: "network_idle", idleMs: 150, timeoutMs: 2000 }));
  return tabId;
}
async function compareAfterFailure(tabId, step) {
  const metrics = (await pageMetrics(native, worker, tabId)).page;
  const clip = step.clip ?? { x: 0, y: 0, width: metrics.width, height: metrics.height };
  const same = { format: "png", captureBeyondViewport: false, clip: {
    x: metrics.scrollX + clip.x, y: metrics.scrollY + clip.y,
    width: clip.width, height: clip.height, scale: 1 / metrics.dpr,
  } };
  for (const [name, params] of [["native-same-params", same],
    ["native-no-clip", { format: "png", captureBeyondViewport: false }]]) {
    const result = await nativeComparison(native, worker, tabId, params, directory, name);
    steps.push({ phase: "failure-comparison", result });
    await writeFile(`${directory}/steps.json`, JSON.stringify(steps, null, 2));
    process.stdout.write(JSON.stringify({ phase: name, finishedAt: result.finishedAt,
      error: result.error, pendingAt25s: result.pendingAt25s }) + "\n");
  }
}
async function captureStep(tabId, name, step) {
  const record = { name, tabId, requested: step, startedAt: Date.now() }; steps.push(record);
  record.viewport = unpack(await call("set_viewport", { tabId, width: step.width, height: step.height }));
  record.mutation = await js(tabId, `const rendered=await viewportFixture.render(${JSON.stringify(step.panel)});
    const styleCycle=viewportFixture.styleCycle();
    document.getElementById('row').scrollIntoView({block:'center'});
    return {...rendered,styleCycle,scrollX,scrollY,
      row:document.getElementById('row').getBoundingClientRect().toJSON()};`);
  record.before = await pageMetrics(native, worker, tabId);
  assert.equal(record.before.tab.active, false, "Diagnostic tab must remain background.");
  assert.equal(record.before.page.width, step.width);
  assert.equal(record.before.page.height, step.height);
  const args = { tabId, action: "screenshot", savePath: `${name}.png`,
    ...(step.clip ? { clip: step.clip } : {}) };
  try {
    const result = await call("computer", args);
    assert.notEqual(result.isError, true, JSON.stringify(result));
    const image = result.content.find(item => item.type === "image"); assert.ok(image);
    const bytes = Buffer.from(image.data, "base64");
    const path = `${directory}/${name}.png`;
    assert.deepEqual(await readFile(path), bytes, "Saved file must match returned PNG.");
    record.dimensions = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    assert.deepEqual(record.dimensions, [step.clip?.width ?? step.width, step.clip?.height ?? step.height]);
    record.sha256 = hash(bytes); record.status = "PASS";
  } catch (error) {
    record.status = "FAIL"; record.error = String(error); screenshotFailure = true;
  }
  record.finishedAt = Date.now(); record.after = await pageMetrics(native, worker, tabId);
  await writeFile(`${directory}/steps.json`, JSON.stringify(steps, null, 2));
  process.stdout.write(JSON.stringify({ name, status: record.status, elapsedMs:
    calls.findLast(row => row.name === "computer")?.elapsedMs, error: record.error }) + "\n");
  if (screenshotFailure) await compareAfterFailure(tabId, step);
  return !screenshotFailure;
}

try {
  fixture = await viewportFixture(); state = await startEnvironment();
  await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
  transport = new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL("../../../../mie-mcp/dist/index.js", import.meta.url))],
    stderr: "pipe", env: { ...getDefaultEnvironment(), MIE_BRIDGE_SOCKET: state.socketPath,
      TMPDIR: `${state.tempRoot}/tmp`, HOME: `${state.tempRoot}/home`,
      MIE_PROFILE_REGISTRY_DIR: `${state.tempRoot}/home/.config/mie/profiles`,
      MIE_SCREENSHOT_DIR: directory } });
  transport.stderr.on("data", chunk => stderr.push(chunk.toString()));
  client = new Client({ name: "screenshot-viewport-diagnostic", version: "1.0.0" });
  await client.connect(transport);
  native = await diagnosticCdp(state); worker = (await native.worker()).sessionId;
  const runtime = { extension: await native.evaluate(worker, "chrome.runtime.getManifest().version"),
    chrome: await native.send("Browser.getVersion"), mcp: client.getServerVersion(),
    profiles: unpack(await call("profiles_list")), capturedAt: Date.now() };
  await writeFile(`${directory}/runtime.json`, JSON.stringify(runtime, null, 2));
  const main = await create();
  const matrix = [
    { width: 1666, height: 918, panel: "side" },
    { width: 390, height: 844, panel: "side" },
    { width: 1666, height: 918, panel: "battle" },
    { width: 390, height: 844, panel: "side" },
    { width: 1666, height: 918, panel: "side" },
    { width: 390, height: 844, panel: "battle", clip: { x: 0, y: 300, width: 390, height: 400 } },
  ];
  for (const [index, step] of matrix.entries()) {
    if (!await captureStep(main, `transition-${index}`, step)) break;
  }
  if (!screenshotFailure) {
    const fresh = await create();
    for (const [index, step] of [matrix[0], { width: 390, height: 844, panel: "battle" }].entries()) {
      if (!await captureStep(fresh, `fresh-${index}`, step)) break;
    }
  }
} catch (error) {
  errors.push({ phase: "diagnostic", error: error.stack ?? String(error) });
} finally {
  if (client && tabs.size) {
    try { unpack(await call("tabs_close", { tabIds: [...tabs] })); }
    catch (error) { errors.push({ phase: "managed-tabs-close", error: String(error) }); }
  }
  native?.close();
  try { if (client) await client.close(); else if (transport) await transport.close(); }
  catch (error) { errors.push({ phase: "sdk-close", error: String(error) }); }
  try { await fixture?.close(); }
  catch (error) { errors.push({ phase: "fixture-close", error: String(error) }); }
  if (state) {
    try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
    catch (error) { errors.push({ phase: "log-copy", error: String(error) }); }
    try {
      await cleanEnvironment(state);
      assert.equal(await readEnvironmentState(), undefined);
      await assert.rejects(access(state.tempRoot), { code: "ENOENT" });
      assert.throws(() => process.kill(state.pid, 0), { code: "ESRCH" });
      await writeFile(`${directory}/cleanup.json`, JSON.stringify({ status: "PASS", pid: state.pid,
        pidAbsent: true, tempRootAbsent: true, stateAbsent: true }, null, 2));
    } catch (error) { errors.push({ phase: "owned-cleanup", error: String(error) }); }
  }
  let freshness = "PASS";
  try { assert.deepEqual(await identity(), before); }
  catch (error) { freshness = "FAIL"; errors.push({ phase: "freshness", error: String(error) }); }
  await writeFile(`${directory}/steps.json`, JSON.stringify(steps, null, 2));
  await writeFile(`${directory}/stderr.log`, stderr.join(""));
  await writeFile(`${directory}/manifest.json`, JSON.stringify({
    conclusion: screenshotFailure ? "SCREENSHOT_FAILURE_OBSERVED" : errors.length
      ? "DIAGNOSTIC_INCOMPLETE" : "NOT_REPRODUCED_IN_BOUNDED_MATRIX",
    screenshotCalls: calls.filter(row => row.name === "computer").length,
    steps: steps.map(row => ({ name: row.name ?? row.result?.name, status: row.status,
      dimensions: row.dimensions })), errors, freshness, screenshotReview: "pending",
    scope: "One isolated CFT matrix, no display power changes, no product build",
  }, null, 2));
  if (screenshotFailure || errors.length || freshness !== "PASS") process.exitCode = 1;
  process.stdout.write(JSON.stringify({ directory, screenshotFailure, errors, freshness }) + "\n");
}
