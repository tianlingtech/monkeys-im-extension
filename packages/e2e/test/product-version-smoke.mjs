import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { startEnvironment, cleanEnvironment } from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { exampleClient } from "../dist/example-needs-client.js";
import { diagnosticCdp, optionsUrl } from "../dist/browser-failure-observer.js";
import { startModelsFeedbackFixture } from "../dist/models-feedback-fixture.js";
import { modelsInputCases } from "../dist/models-feedback-input-cases.js";
import { Harness } from "../dist/user-needs-harness.js";

const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const args = z.tuple([Hash, Hash, Hash, z.literal("--handoff").optional()])
  .parse(process.argv.slice(2));
const files = ["background.js", "options.js", "manifest.json"];
async function identity() {
  const extension = await Promise.all(files.map(async file => ({ file,
    sha256: createHash("sha256").update(await readFile(
      `packages/extension/dist/${file}`)).digest("hex"),
  })));
  return { base: await exampleBuildIdentity(), extension };
}
const before = await identity();
assert.deepEqual(before.extension.map(row => row.sha256), args.slice(0, 3));
const directory = ".e2e-test/runs/product-version-" +
  new Date().toISOString().replace(/[:.]/g, "-");
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
const results = [];
const pages = [];
let state;
let fixture;
let client;
let cdp;
let handedOff = false;
let freshness = "NOT_CHECKED";
let cleanup = "NOT_CREATED";

async function optionsPage(name) {
  const targetId = z.string().parse((await cdp.send("Target.createTarget", {
    url: optionsUrl, background: true,
  })).targetId);
  pages.push(targetId);
  const session = z.string().parse((await cdp.send("Target.attachToTarget", {
    targetId, flatten: true,
  })).sessionId);
  await cdp.send("Runtime.enable", {}, session);
  await cdp.send("Page.enable", {}, session);
  const snapshot = await cdp.evaluate(session, `(async () => {
    const deadline = Date.now() + 3000;
    while (document.querySelector('#version')?.textContent !== 'v0.5.0' &&
      Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
    const node = document.querySelector('#version');
    const rect = node?.getBoundingClientRect();
    return { version: chrome.runtime.getManifest().version,
      text: node?.textContent, visible: Boolean(rect?.width && rect?.height &&
      getComputedStyle(node).visibility !== 'hidden'), url: location.href };
  })()`);
  assert.deepEqual(snapshot, { version: "0.5.0", text: "v0.5.0", visible: true,
    url: optionsUrl });
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png", captureBeyondViewport: false,
  }, session);
  await writeFile(`${directory}/${name}.png`,
    Buffer.from(z.string().parse(shot.data), "base64"));
  results.push({ name, status: "PASS", snapshot });
  return session;
}

async function recoverBridge(tabId) {
  const deadline = Date.now() + 8000;
  let last;
  do {
    let connection;
    try {
      connection = await exampleClient(state.socketPath);
      const context = await connection.request("tabs_context", {});
      assert.ok(z.array(z.object({ tabId: z.number() })).parse(context.tabs)
        .some(row => row.tabId === tabId));
      return context;
    } catch (error) {
      last = String(error);
      if (!/NOT_SENT|LINK_LOST|ECONNRESET|ENOENT|ECONNREFUSED/.test(last)) throw error;
    } finally { connection?.close(); }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error(`Bridge recovery failed: ${last}`);
}

async function smoke() {
  const firstWorker = await cdp.worker();
  assert.equal(await cdp.evaluate(firstWorker.sessionId,
    "chrome.runtime.getManifest().version"), "0.5.0");
  const tabId = z.number().parse((await client.request("tabs_create", {
    url: fixture.origin,
  })).tabId);
  const options = await optionsPage("settings-before-reload");
  await cdp.evaluate(options, `(() => {
    setTimeout(() => chrome.runtime.reload(), 100); return true;
  })()`);
  const secondWorker = await cdp.worker(firstWorker.targetId);
  assert.notEqual(secondWorker.targetId, firstWorker.targetId);
  assert.equal(await cdp.evaluate(secondWorker.sessionId,
    "chrome.runtime.getManifest().version"), "0.5.0");
  const bridge = await recoverBridge(tabId);
  results.push({ name: "runtime-reload", status: "PASS", firstWorker,
    secondWorker, bridge, version: "0.5.0" });
  await optionsPage("settings-after-reload");
  const h = new Harness(client, tabId, tabId, fixture.origin, fixture.origin,
    directory, state.pid);
  for (const name of ["keyboard-meta-a-backspace", "type-explicit-target"]) {
    const test = modelsInputCases.find(row => row.name === name);
    assert.ok(test);
    h.evidence.length = 0;
    await h.reset();
    try { await test.run(h); results.push({ name, status: "PASS" }); }
    finally {
      await writeFile(`${directory}/${name}.json`, JSON.stringify(h.evidence, null, 2));
    }
  }
  await client.request("tabs_close", { tabIds: [tabId] });
  const targets = z.array(z.object({ targetId: z.string() }))
    .parse((await cdp.send("Target.getTargets")).targetInfos);
  for (const targetId of pages) {
    if (targets.some(row => row.targetId === targetId)) {
      await cdp.send("Target.closeTarget", { targetId });
    }
  }
  assert.deepEqual((await client.request("tabs_context", {})).tabs, []);
}

try {
  fixture = await startModelsFeedbackFixture();
  state = await startEnvironment();
  await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
  client = await exampleClient(state.socketPath);
  cdp = await diagnosticCdp(state);
  await smoke();
  const after = await identity();
  freshness = JSON.stringify(after) === JSON.stringify(before) ? "PASS" : "FAIL";
  assert.deepEqual(after, before);
  if (args[3] === "--handoff") {
    await writeFile(`${directory}/config.json`, JSON.stringify({
      MIE_BRIDGE_SOCKET: state.socketPath, TMPDIR: `${state.tempRoot}/tmp`,
      MIE_PROFILE_REGISTRY_DIR: `${process.cwd()}/${directory}/registry`,
    }, null, 2));
    handedOff = true;
  }
} catch (error) {
  results.push({ name: "smoke-error", status: "FAIL",
    detail: error instanceof Error ? error.stack : String(error) });
  process.exitCode = 1;
} finally {
  cdp?.close(); client?.close();
  try { if (fixture) await fixture.close(); }
  catch (error) {
    handedOff = false;
    process.exitCode = 1;
    results.push({ name: "fixture-cleanup", status: "FAIL", detail: String(error) });
  }
  if (state && !handedOff) {
    try {
      try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
      finally { await cleanEnvironment(state); }
      cleanup = "PASS";
    } catch (error) {
      cleanup = "FAIL";
      process.exitCode = 1;
      results.push({ name: "browser-cleanup", status: "FAIL", detail: String(error) });
    }
  }
  await writeFile(`${directory}/manifest.json`, JSON.stringify({ results,
    handedOff, cleanup: handedOff ? "PENDING_PEER_RELEASE" : cleanup,
    screenshotReview: "pending", freshness,
  }, null, 2));
  process.stdout.write(JSON.stringify({ directory, results, handedOff, state }) + "\n");
}
