import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, startEnvironment,
  type EnvironmentState } from "./environment.js";
import { exampleClient } from "./example-needs-client.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { failureStatus } from "./followups-outcome.js";
import { Harness, type Case } from "./user-needs-harness.js";
import { startModelsFeedbackFixture } from "./models-feedback-fixture.js";
import { modelsInputCases, clearReactControlled }
  from "./models-feedback-input-cases.js";
import { modelsObservationCases } from "./models-feedback-observation-cases.js";
import { modelsVisualCases } from "./models-feedback-visual-cases.js";
import { modelsScriptCases } from "./models-feedback-script-cases.js";
import { modelsFrameCases, modelsOopifCases, modelsNestedRepeatCase }
  from "./models-feedback-frame-cases.js";
import { buildModelsReact } from "./models-feedback-react.js";

type Result = { name: string; status: "PASS" | "FAIL" | "BLOCKED";
  detail?: string };
const detail = (error: unknown) => error instanceof Error
  ? error.stack ?? error.message : String(error);
type Fixture = Awaited<ReturnType<typeof startModelsFeedbackFixture>>;

async function run(h: Harness, cases: readonly Case[], results: Result[]) {
  for (const test of cases) {
    h.evidence.length = 0;
    const startedAt = Date.now();
    try {
      await h.reset();
      await test.run(h);
      results.push({ name: test.name, status: "PASS" });
    } catch (error) {
      results.push({ name: test.name, status: failureStatus(error),
        detail: detail(error) });
    }
    await writeFile(`${h.directory}/${test.name}.json`, JSON.stringify({
      startedAt, finishedAt: Date.now(), result: results.at(-1),
      evidence: h.evidence,
    }, null, 2));
    process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
  }
}

async function execute(state: EnvironmentState, fixture: Fixture,
  directory: string, results: Result[], framesOnly: boolean) {
  const client = await exampleClient(state.socketPath);
  try {
    const context = await client.request("tabs_context", {});
    const first = await client.request("tabs_create", {});
    const tabId = z.number().int().positive().parse(first.tabId);
    await client.request("navigate", { tabId, url: fixture.origin });
    const second = await client.request("tabs_create", { url: fixture.origin });
    const secondId = z.number().int().positive().parse(second.tabId);
    const after = await client.request("tabs_context", {});
    await writeFile(`${directory}/fresh-profile-sequence.json`,
      JSON.stringify({ context, first, second, after }, null, 2));
    const h = new Harness(client, tabId, secondId, fixture.origin, fixture.origin,
      directory, state.pid);
    const cases = [...modelsInputCases,
      { name: "real-react-controlled-clear", run: clearReactControlled },
      ...modelsVisualCases, ...modelsScriptCases,
      ...modelsFrameCases, ...modelsOopifCases(state), modelsNestedRepeatCase(state),
      ...modelsObservationCases(fixture)];
    await run(h, framesOnly ? [...modelsFrameCases, ...modelsOopifCases(state),
      modelsNestedRepeatCase(state)]
      : cases, results);
    await client.request("tabs_close", { tabIds: [tabId, secondId] });
  } finally { client.close(); }
}

async function finalize(state: EnvironmentState | undefined,
  fixture: Fixture | undefined, directory: string, results: Result[]) {
  if (fixture) {
    try {
      await writeFile(`${directory}/fixture.json`,
        JSON.stringify(fixture.audit(), null, 2));
    } catch (error) {
      results.push({ name: "fixture-evidence", status: "FAIL", detail: detail(error) });
    }
  }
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
      ...(outcome.status === "rejected" ? { detail: detail(outcome.reason) } : {}),
    });
  }
}

async function main() {
  const args = z.tuple([z.literal("--frozen-background-sha256"),
    z.string().regex(/^[a-f0-9]{64}$/), z.literal("--react-package-json"),
    z.string().startsWith("/").endsWith("/package.json"),
    z.literal("--frames-only").optional()])
    .parse(process.argv.slice(2));
  const before = await exampleBuildIdentity();
  assert.equal(before.hashes.find(row => row.file.endsWith("background.js"))
    ?.sha256, args[1], "Frozen background hash mismatch.");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/models-feedback-${stamp}`;
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  const results: Result[] = [];
  let fixture: Fixture | undefined;
  let state: EnvironmentState | undefined;
  try {
    const react = await buildModelsReact(args[3]);
    await writeFile(`${directory}/react-fixture.json`, JSON.stringify({
      versions: react.versions, sha256: react.sha256,
    }, null, 2));
    fixture = await startModelsFeedbackFixture(react.bundle);
    state = await startEnvironment();
    await execute(state, fixture, directory, results, args[4] === "--frames-only");
  } catch (error) {
    results.push({ name: "run-error", status: failureStatus(error),
      detail: detail(error) });
  } finally {
    await finalize(state, fixture, directory, results);
    try { assert.deepEqual(await exampleBuildIdentity(), before); }
    catch (error) {
      results.push({ name: "build-freshness", status: "FAIL", detail: detail(error) });
    }
    await writeFile(`${directory}/manifest.json`, JSON.stringify({
      target: "local-fresh", dataTier: "disposable", results,
      screenshotReview: "pending", mcpCoverage: "separate",
    }, null, 2));
    if (results.some(row => row.status !== "PASS")) process.exitCode = 1;
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${detail(error)}\n`);
  process.exitCode = 1;
});
