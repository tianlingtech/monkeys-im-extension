import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, type EnvironmentState }
  from "./environment.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { exampleClient } from "./example-needs-client.js";
import { diagnosticCdp } from "./browser-failure-observer.js";
import { failureStatus } from "./followups-outcome.js";
import { Harness, type Case } from "./user-needs-harness.js";
import { startNetworkFeedbackFixture } from "./network-feedback-fixture.js";
import { networkIdleCases } from "./network-feedback-idle-cases.js";
import { networkFilterCases } from "./network-feedback-filter-cases.js";
import { success, type NetworkFixture } from "./network-feedback-helpers.js";

type Result = { name: string; status: "PASS" | "FAIL" | "BLOCKED";
  detail?: string };
const detail = (error: unknown) => error instanceof Error
  ? error.stack ?? error.message : String(error);
async function identity() {
  const manifest = await readFile("packages/extension/dist/manifest.json");
  return { ...await exampleBuildIdentity(),
    manifestSha256: createHash("sha256").update(manifest).digest("hex") };
}

async function testOne(test: Case, state: EnvironmentState, fixture: NetworkFixture,
  directory: string, results: Result[]) {
  const client = await exampleClient(state.socketPath);
  let tabId: number | undefined;
  let h: Harness | undefined;
  const startedAt = Date.now();
  try {
    tabId = z.number().parse((await client.request("tabs_create", {
      url: fixture.origin, captureNetwork: true,
    })).tabId);
    h = new Harness(client, tabId, tabId, fixture.origin, fixture.origin,
      directory, state.pid);
    await success(h);
    await test.run(h);
    results.push({ name: test.name, status: "PASS" });
  } catch (error) {
    results.push({ name: test.name, status: failureStatus(error), detail: detail(error) });
  } finally {
    try {
      if (tabId !== undefined) await client.request("tabs_close", { tabIds: [tabId] });
    } catch (error) {
      results.push({ name: `${test.name}-tab-cleanup`, status: "FAIL",
        detail: detail(error) });
    } finally { client.close(); }
    await writeFile(`${directory}/${test.name}.json`, JSON.stringify({
      startedAt, finishedAt: Date.now(), evidence: h?.evidence ?? [],
      fixtureAudit: fixture.audit(),
      results: results.filter(row => row.name.startsWith(test.name)),
    }, null, 2));
    process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
  }
}

async function runtimeVersion(state: EnvironmentState, directory: string) {
  const native = await diagnosticCdp(state);
  try {
    const worker = await native.worker();
    const version = await native.evaluate(worker.sessionId,
      "chrome.runtime.getManifest().version");
    await writeFile(`${directory}/runtime.json`, JSON.stringify({ worker, version }, null, 2));
    assert.equal(version, "0.6.0");
  } finally { native.close(); }
}

async function cleanup(state: EnvironmentState | undefined,
  fixture: NetworkFixture | undefined, directory: string, results: Result[]) {
  if (state) {
    try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
    catch (error) {
      results.push({ name: "chrome-log", status: "FAIL", detail: detail(error) });
    }
  }
  const jobs: { name: string; run: () => Promise<unknown> }[] = [];
  if (state) jobs.push({ name: "browser-cleanup", run: () => cleanEnvironment(state) });
  if (fixture) jobs.push({ name: "fixture-cleanup", run: () => fixture.close() });
  const settled = await Promise.allSettled(jobs.map(job => job.run()));
  for (const [index, outcome] of settled.entries()) {
    results.push({ name: jobs[index]!.name,
      status: outcome.status === "fulfilled" ? "PASS" : "FAIL",
      ...(outcome.status === "rejected" ? { detail: detail(outcome.reason) } : {}) });
  }
}

async function main() {
  const hash = z.string().regex(/^[a-f0-9]{64}$/);
  const [background, manifest, only] = z.tuple([hash, hash,
    z.string().regex(/^[a-z0-9,-]+$/).optional()]).parse(process.argv.slice(2));
  const before = await identity();
  assert.equal(before.hashes.find(row => row.file.endsWith("background.js"))?.sha256,
    background, "Frozen background mismatch.");
  assert.equal(before.manifestSha256, manifest, "Frozen manifest mismatch.");
  const directory = ".e2e-test/runs/network-feedback-" +
    new Date().toISOString().replace(/[:.]/g, "-");
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  const results: Result[] = [];
  let state: EnvironmentState | undefined;
  let fixture: NetworkFixture | undefined;
  try {
    fixture = await startNetworkFeedbackFixture();
    state = await startEnvironment();
    await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
    await runtimeVersion(state, directory);
    const all = [...networkIdleCases(fixture), ...networkFilterCases(fixture, state)];
    const cases = only ? all.filter(row => only.split(",").includes(row.name)) : all;
    assert.ok(cases.length > 0, "No selected cases.");
    for (const test of cases) await testOne(test, state, fixture, directory, results);
  } catch (error) {
    results.push({ name: "run-error", status: failureStatus(error), detail: detail(error) });
  } finally {
    await cleanup(state, fixture, directory, results);
    let freshness = "PASS";
    try { assert.deepEqual(await identity(), before); }
    catch (error) {
      freshness = "FAIL";
      results.push({ name: "build-freshness", status: "FAIL", detail: detail(error) });
    }
    await writeFile(`${directory}/manifest.json`, JSON.stringify({
      target: "local-fresh", dataTier: "disposable", results, freshness,
      screenshotReview: "pending", mcpCoverage: "separate",
      unitOnly: ["type length 64", "10000 request overflow", "exact deadline race"],
    }, null, 2));
    if (results.some(row => row.status !== "PASS")) process.exitCode = 1;
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${detail(error)}\n`);
  process.exitCode = 1;
});
