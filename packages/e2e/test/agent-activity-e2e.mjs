import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, copyFile, access } from "node:fs/promises";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, readEnvironmentState }
  from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { exampleClient } from "../dist/example-needs-client.js";
import { diagnosticCdp } from "../dist/browser-failure-observer.js";
import { startAgentActivityFixture } from "../dist/agent-activity-fixture.js";
import { ActivityHarness } from "./agent-activity-harness.mjs";
import { lifecycleCases } from "./agent-activity-lifecycle.mjs";
import { interactionCases } from "./agent-activity-interaction.mjs";
import { screenshotCases } from "./agent-activity-screenshots.mjs";
import { closeActivityFixture } from "./agent-activity-cleanup.mjs";

const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const [background, manifest, only] = z.tuple([Hash, Hash,
  z.string().regex(/^[a-z0-9,-]+$/).optional()]).parse(process.argv.slice(2));
const detail = error => error instanceof Error ? error.stack : String(error);
async function identity() {
  return { ...await exampleBuildIdentity(), manifestSha256: createHash("sha256")
    .update(await readFile("packages/extension/dist/manifest.json")).digest("hex") };
}
const before = await identity();
assert.equal(before.hashes.find(row => row.file.endsWith("background.js")).sha256, background);
assert.equal(before.manifestSha256, manifest);
const directory = ".e2e-test/runs/agent-activity-" +
  new Date().toISOString().replace(/[:.]/g, "-");
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
let state, fixture, native, client;
const results = [];

async function testOne(test, worker) {
  const h = new ActivityHarness(client, native, worker, fixture, directory);
  const startedAt = Date.now();
  const traceStart = native.trace.length;
  try {
    await test.run(h);
    results.push({ name: test.name, status: "PASS" });
  } catch (error) {
    results.push({ name: test.name, status: "FAIL", detail: detail(error) });
  } finally {
    try { await h.closeAll(); }
    catch (error) {
      results.push({ name: `${test.name}-cleanup`, status: "FAIL", detail: detail(error) });
    }
    const warnings = native.trace.slice(traceStart).filter(row =>
      row.message?.method === "Runtime.consoleAPICalled" ||
      row.message?.method === "Runtime.exceptionThrown");
    await writeFile(`${directory}/${test.name}.json`, JSON.stringify({
      startedAt, finishedAt: Date.now(), evidence: h.evidence, warnings,
      results: results.filter(row => row.name.startsWith(test.name)),
    }, null, 2));
    process.stdout.write(JSON.stringify(results.at(-1)) + "\n");
  }
}

try {
  fixture = await startAgentActivityFixture();
  state = await startEnvironment();
  await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
  client = await exampleClient(state.socketPath); native = await diagnosticCdp(state);
  const worker = await native.worker();
  const version = await native.evaluate(worker.sessionId, "chrome.runtime.getManifest().version");
  const manifest = JSON.parse(await readFile(
    new URL("../../extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(version, manifest.version);
  await writeFile(`${directory}/runtime.json`, JSON.stringify({ version, worker }, null, 2));
  const all = [...lifecycleCases, ...interactionCases, ...screenshotCases];
  const tests = only ? all.filter(row => only.split(",").includes(row.name)) : all;
  assert.ok(tests.length);
  for (const test of tests) await testOne(test, worker.sessionId);
} catch (error) {
  results.push({ name: "run-error", status: "FAIL", detail: detail(error) });
} finally {
  native?.close(); client?.close();
  await closeActivityFixture(fixture, directory, results);
  if (state) {
    try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
    catch (error) { results.push({ name: "log-copy", status: "FAIL", detail: detail(error) }); }
    try {
      await cleanEnvironment(state);
      assert.equal(await readEnvironmentState(), undefined);
      await assert.rejects(access(state.tempRoot), { code: "ENOENT" });
      assert.throws(() => process.kill(state.pid, 0), { code: "ESRCH" });
      await writeFile(`${directory}/cleanup.json`, JSON.stringify({ status: "PASS",
        pid: state.pid, pidAbsent: true, tempRootAbsent: true, stateAbsent: true }, null, 2));
    } catch (error) { results.push({ name: "owned-cleanup", status: "FAIL", detail: detail(error) }); }
  }
  let freshness = "PASS";
  try { assert.deepEqual(await identity(), before); }
  catch (error) {
    freshness = "FAIL";
    results.push({ name: "freshness", status: "FAIL", detail: detail(error) });
  }
  await writeFile(`${directory}/manifest.json`, JSON.stringify({ results, freshness,
    screenshotReview: "pending", target: "local-fresh",
    limits: ["65s lease and hidden watchdog", "stalled decorative CDP transport",
      "top-layer and fullscreen coverage"],
  }, null, 2));
  if (results.some(row => row.status !== "PASS")) process.exitCode = 1;
  process.stdout.write(`Evidence: ${directory}\n`);
}
