import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, startEnvironment,
  type EnvironmentState } from "./environment.js";
import { exampleClient } from "./example-needs-client.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { Harness } from "./user-needs-harness.js";
import { startRequestFeedbackFixture } from "./request-feedback-fixture.js";
import { feedbackCases } from "./request-feedback-cases.js";

async function run(h: Harness) {
  const results = [];
  for (const test of feedbackCases) {
    h.evidence.length = 0;
    try {
      await test.run(h);
      results.push({ name: test.name, status: "PASS" });
    } catch (error) {
      results.push({ name: test.name, status: "FAIL", detail: String(error) });
      process.exitCode = 1;
    }
    await writeFile(`${h.directory}/${test.name}.json`,
      JSON.stringify(h.evidence, null, 2));
    process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
  }
  return results;
}

async function main() {
  if (!process.argv.includes("--frozen-build")) {
    throw new Error("Wait for the product coordinator's frozen build notice.");
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/request-feedback-${stamp}`;
  await mkdir(directory, { recursive: true });
  const before = await exampleBuildIdentity();
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  const fixture = await startRequestFeedbackFixture();
  let other: Awaited<ReturnType<typeof startRequestFeedbackFixture>> | undefined;
  let state: EnvironmentState | undefined;
  let client: Awaited<ReturnType<typeof exampleClient>> | undefined;
  let results: Awaited<ReturnType<typeof run>> = [];
  try {
    other = await startRequestFeedbackFixture();
    fixture.target(other.origin);
    other.target(fixture.origin);
    state = await startEnvironment();
    client = await exampleClient(state.socketPath);
    const tabId = z.number().parse((await client.request("tabs_create", {})).tabId);
    await client.request("navigate", { tabId, url: fixture.origin });
    const h = new Harness(client, tabId, tabId, fixture.origin, other.origin,
      directory, state.pid);
    results = await run(h);
    await client.request("tabs_close", { tabIds: [tabId] });
  } finally {
    client?.close();
    try { await cleanup(state, directory); }
    finally { await Promise.all([fixture.close(), other?.close()]); }
    const after = await exampleBuildIdentity();
    await writeFile(`${directory}/manifest.json`, JSON.stringify({ results,
      freshness: JSON.stringify(before) === JSON.stringify(after),
      cleanup: "PASS", screenshotReview: "pending", mcpCoverage: "separate",
    }, null, 2));
    assert.deepEqual(after, before, "Product build changed during acceptance.");
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

async function cleanup(state: EnvironmentState | undefined, directory: string) {
  if (!state) return;
  try {
    await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`);
  } finally { await cleanEnvironment(); }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
