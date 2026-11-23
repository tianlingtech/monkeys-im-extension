import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile, copyFile, mkdir, access } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, readEnvironmentState }
  from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { exampleClient } from "../dist/example-needs-client.js";
import { diagnosticCdp } from "../dist/browser-failure-observer.js";
import { Harness } from "../dist/user-needs-harness.js";
import { failureStatus } from "../dist/followups-outcome.js";
import { startFileInputConsumptionFixture } from "../dist/file-input-consumption-fixture.js";
import { fileInputConsumptionCases } from "../dist/file-input-consumption-cases.js";
import { fileInputFrameCases } from "../dist/file-input-consumption-frame-cases.js";

const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const [background, manifest, only] = z.tuple([Hash, Hash,
  z.string().regex(/^[a-z0-9,-]+$/).optional()]).parse(process.argv.slice(2));
const detail = error => error instanceof Error ? error.stack : String(error);
async function identity() {
  return { ...await exampleBuildIdentity(), manifestSha256: createHash("sha256")
    .update(await readFile("packages/extension/dist/manifest.json")).digest("hex") };
}
const before = await identity();
assert.equal(before.hashes.find(row => row.file.endsWith("background.js")).sha256,
  background);
assert.equal(before.manifestSha256, manifest);
const directory = ".e2e-test/runs/file-input-consumption-fixed-" +
  new Date().toISOString().replace(/[:.]/g, "-");
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
const results = [];
let fixture;
let state;
let client;

async function run(test) {
  let tabId;
  let h;
  const startedAt = Date.now();
  try {
    tabId = z.number().parse((await client.request("tabs_create", {})).tabId);
    h = new Harness(client, tabId, tabId, fixture.origin, fixture.origin,
      directory, state.pid);
    await test.run(h);
    results.push({ name: test.name, status: "PASS" });
  } catch (error) {
    results.push({ name: test.name, status: failureStatus(error), detail: detail(error) });
  } finally {
    if (tabId !== undefined) {
      try { await client.request("tabs_close", { tabIds: [tabId] }); }
      catch (error) {
        results.push({ name: `${test.name}-cleanup`, status: "FAIL", detail: detail(error) });
      }
    }
    await writeFile(`${directory}/${test.name}.json`, JSON.stringify({
      startedAt, finishedAt: Date.now(), evidence: h?.evidence ?? [],
      results: results.filter(row => row.name.startsWith(test.name)),
    }, null, 2));
    process.stdout.write(JSON.stringify(results.at(-1)) + "\n");
  }
}

async function verifyRuntime() {
  const native = await diagnosticCdp(state);
  try {
    const worker = await native.worker();
    const version = await native.evaluate(worker.sessionId,
      "chrome.runtime.getManifest().version");
    await writeFile(`${directory}/runtime.json`, JSON.stringify({ worker, version }, null, 2));
    assert.equal(version, "0.6.1");
  } finally { native.close(); }
}

async function prepareFiles() {
  const definitions = [["synthetic.txt", "Synthetic file event consumption fixture.\n"],
    ["second.txt", "Second local fixture file.\n"]];
  const files = { paths: [], metadata: [] };
  for (const [name, content] of definitions) {
    const path = join(state.tempRoot, name);
    await writeFile(path, content, { mode: 0o600 });
    files.paths.push(path); files.metadata.push({ name, size: Buffer.byteLength(content) });
  }
  return files;
}

try {
  fixture = await startFileInputConsumptionFixture();
  state = await startEnvironment();
  await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
  await verifyRuntime();
  client = await exampleClient(state.socketPath);
  const files = await prepareFiles();
  const cases = [...fileInputConsumptionCases(state, files),
    ...fileInputFrameCases(state, files.paths[0], files.metadata[0].size)];
  const selected = only ? cases.filter(row => only.split(",").includes(row.name)) : cases;
  assert.ok(selected.length > 0);
  for (const test of selected) await run(test);
  assert.ok(fixture.audit().every(row => row.method === "GET"));
  await writeFile(`${directory}/fixture.json`, JSON.stringify(fixture.audit(), null, 2));
} catch (error) {
  results.push({ name: "run-error", status: "FAIL", detail: detail(error) });
} finally {
  client?.close();
  if (state) {
    try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
    catch (error) { results.push({ name: "log-copy", status: "FAIL", detail: detail(error) }); }
    try {
      await cleanEnvironment(state);
      assert.equal(await readEnvironmentState(), undefined);
      await assert.rejects(access(state.tempRoot), { code: "ENOENT" });
      assert.throws(() => process.kill(state.pid, 0), { code: "ESRCH" });
      await writeFile(`${directory}/cleanup.json`, JSON.stringify({ status: "PASS",
        pid: state.pid, pidAbsent: true, tempRootAbsent: true, stateAbsent: true,
        temporaryFilesRemoved: true,
      }, null, 2));
      results.push({ name: "owned-cleanup", status: "PASS" });
    } catch (error) {
      results.push({ name: "owned-cleanup", status: "FAIL", detail: detail(error) });
    }
  }
  try { await fixture?.close(); }
  catch (error) { results.push({ name: "fixture-cleanup", status: "FAIL", detail: detail(error) }); }
  let freshness = "PASS";
  try { assert.deepEqual(await identity(), before); }
  catch (error) {
    freshness = "FAIL";
    results.push({ name: "freshness", status: "FAIL", detail: detail(error) });
  }
  await writeFile(`${directory}/manifest.json`, JSON.stringify({ results, freshness,
    screenshotReview: "pending", target: "local-fresh", automaticWriteRetry: false,
  }, null, 2));
  if (results.some(row => row.status !== "PASS")) process.exitCode = 1;
  process.stdout.write(`Evidence: ${directory}\n`);
}
