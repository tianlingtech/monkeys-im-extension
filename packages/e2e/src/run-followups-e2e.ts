import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, readCdpEndpoint, startEnvironment,
  type EnvironmentState } from "./environment.js";
import { exampleClient } from "./example-needs-client.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { FocusObserver } from "./focus-observer.js";
import { auditReload, followupsAuditCases } from "./followups-audit-cases.js";
import { startFollowupsFixture } from "./followups-fixture.js";
import { followupsHashCases } from "./followups-hash-cases.js";
import { followupsNetworkCases } from "./followups-network-cases.js";
import { enableNativeDiagnostics, nativeReloadEvidence }
  from "./followups-native.js";
import { Harness, type Case } from "./user-needs-harness.js";

type Result = { name: string; status: string; detail?: string };

async function run(h: Harness, cases: readonly Case[], results: Result[],
  observer?: FocusObserver) {
  for (const test of cases) {
    h.evidence.length = 0;
    try {
      await test.run(h);
      results.push({ name: test.name, status: "PASS" });
    } catch (error) {
      results.push({ name: test.name, status: "FAIL",
        detail: error instanceof Error ? error.stack : String(error) });
      process.exitCode = 1;
    }
    if (observer) {
      h.evidence.push({ chromeEvents: await observer.evaluate(
        "window.focusDiagnostic.events.splice(0)") });
    }
    await writeFile(`${h.directory}/${test.name}.json`,
      JSON.stringify(h.evidence, null, 2));
    process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
  }
}

async function profile(state: EnvironmentState, directory: string,
  fixture: Awaited<ReturnType<typeof startFollowupsFixture>>,
  otherOrigin: string, results: Result[]) {
  let client: Awaited<ReturnType<typeof exampleClient>> | undefined;
  let observer: FocusObserver | undefined;
  try {
    client = await exampleClient(state.socketPath);
    const endpoint = await readCdpEndpoint(state.cdpEndpointPath);
    observer = await FocusObserver.connect(endpoint.wsEndpoint);
    const blank = await client.request("tabs_context", { includeClosed: true });
    assert.deepEqual(blank.closedTabs, []);
    await observer.prepare();
    const tabId = z.number().parse((await client.request("tabs_create", {
      url: fixture.origin, captureNetwork: true,
    })).tabId);
    const h = new Harness(client, tabId, tabId, fixture.origin, otherOrigin,
      directory, state.pid);
    await run(h, followupsNetworkCases(fixture), results, observer);
    await run(h, followupsAuditCases(observer), results, observer);
    await h.raw("navigate", { url: fixture.origin });
    await run(h, followupsHashCases(fixture), results);
    await run(h, [{ name: "audit-extension-reload-clears",
      run: harness => auditReload(harness, observer!) }], results);
    await nativeReloadEvidence(state, directory);
  } finally {
    observer?.close(); client?.close();
    await writeFile(`${directory}/observer.json`,
      JSON.stringify(observer?.trace ?? [], null, 2));
  }
}

async function isolated(directory: string, results: Result[], origin: string) {
  const state = await startEnvironment();
  let client: Awaited<ReturnType<typeof exampleClient>> | undefined;
  try {
    client = await exampleClient(state.socketPath);
    const context = await client.request("tabs_context", { includeClosed: true });
    assert.deepEqual(context.closedTabs, []);
    const tabId = z.number().parse((await client.request("tabs_create", {
      url: origin, captureNetwork: true,
    })).tabId);
    const h = new Harness(client, tabId, tabId, origin, origin, directory, state.pid);
    await h.wait({ state: "network_idle", idleMs: 200, timeoutMs: 2000 });
    await writeFile(`${directory}/profile-isolation.json`,
      JSON.stringify({ context, evidence: h.evidence }, null, 2));
    results.push({ name: "fresh-profile-isolation", status: "PASS" });
  } finally {
    client?.close();
    await cleanup(state, directory, "isolated-chrome.log");
  }
}

async function cleanup(state: EnvironmentState | undefined, directory: string,
  name = "chrome.log") {
  if (!state) return;
  try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/${name}`); }
  finally { await cleanEnvironment(state); }
}

async function main() {
  if (!process.argv.includes("--frozen-build")) {
    throw new Error("Wait for the product coordinator's frozen build notice.");
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/browser-followups-${stamp}`;
  await mkdir(directory, { recursive: true });
  const before = await exampleBuildIdentity();
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  await enableNativeDiagnostics();
  const fixture = await startFollowupsFixture();
  let other: Awaited<ReturnType<typeof startFollowupsFixture>> | undefined;
  const results: Result[] = [];
  let state: EnvironmentState | undefined;
  let failure: string | undefined;
  try {
    other = await startFollowupsFixture();
    state = await startEnvironment();
    await profile(state, directory, fixture, other.origin, results);
    await cleanup(state, directory);
    state = undefined;
    await isolated(directory, results, fixture.origin);
  } catch (error) {
    failure = String(error);
    process.exitCode = 1;
    process.stderr.write(`${failure}\n`);
  } finally {
    try { await cleanup(state, directory); }
    finally { await Promise.all([fixture.close(), other?.close()]); }
    const after = await exampleBuildIdentity();
    await writeFile(`${directory}/manifest.json`, JSON.stringify({
      results, failure, freshness: JSON.stringify(before) === JSON.stringify(after),
      cleanup: "PASS", screenshotReview: "pending",
      limitations: ["24h expiry not exercised in real time",
        "Worker suspension preservation not yet exercised",
        "Native remove failure may require a deterministic test hook"],
    }, null, 2));
    assert.deepEqual(after, before, "Product build changed during acceptance.");
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
