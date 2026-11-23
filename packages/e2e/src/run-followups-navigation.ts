import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, readCdpEndpoint, startEnvironment,
  type EnvironmentState } from "./environment.js";
import { exampleClient } from "./example-needs-client.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { FocusObserver } from "./focus-observer.js";
import { startFollowupsFixture } from "./followups-fixture.js";
import { followupsNetworkCases } from "./followups-network-cases.js";
import { followupsFrameCases } from "./followups-frame-cases.js";
import { followupsAuditCases } from "./followups-audit-cases.js";
import { Harness } from "./user-needs-harness.js";
import { failureStatus } from "./followups-outcome.js";

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/followups-navigation-${stamp}`;
  await mkdir(directory, { recursive: true });
  const before = await exampleBuildIdentity();
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  const fixture = await startFollowupsFixture();
  let state: EnvironmentState | undefined;
  let client: Awaited<ReturnType<typeof exampleClient>> | undefined;
  let observer: FocusObserver | undefined;
  let verdict = "BLOCKED";
  let detail: string | undefined;
  const results: unknown[] = [];
  try {
    state = await startEnvironment();
    client = await exampleClient(state.socketPath);
    observer = await FocusObserver.connect(
      (await readCdpEndpoint(state.cdpEndpointPath)).wsEndpoint);
    await observer.prepare();
    const tabId = z.number().parse((await client.request("tabs_create", {
      url: fixture.origin,
    })).tabId);
    const h = new Harness(client, tabId, tabId, fixture.origin, fixture.origin,
      directory, state.pid);
    const tests = process.argv.includes("--frames") ? followupsFrameCases(fixture)
      : process.argv.includes("--cdp-audit")
        ? followupsAuditCases(observer)
          .filter(item => item.name === "audit-cdp-close")
        : followupsNetworkCases(fixture)
          .filter(item => item.name === "network-navigation-cancels");
    verdict = "PASS";
    for (const test of tests) {
      try { await test.run(h); results.push({ name: test.name, status: "PASS" }); }
      catch (error) {
        verdict = "FAIL";
        process.exitCode = 1;
        detail = error instanceof Error ? error.stack : String(error);
        results.push({ name: test.name, status: "FAIL", detail });
      }
      process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
    }
    const events = await observer.evaluate("window.focusDiagnostic.events");
    await writeFile(`${directory}/events.json`, JSON.stringify(events, null, 2));
    await writeFile(`${directory}/tools.json`, JSON.stringify(h.evidence, null, 2));
    await writeFile(`${directory}/fixture.json`,
      JSON.stringify(fixture.audit(), null, 2));
    await h.screenshot("navigation-fixture");
  } catch (error) {
    verdict = verdict === "BLOCKED" ? failureStatus(error) : "FAIL";
    process.exitCode = 1;
    detail = error instanceof Error ? error.stack : String(error);
    throw error;
  } finally {
    observer?.close(); client?.close();
    try {
      if (state) await copyFile(`${state.tempRoot}/chrome.log`,
        `${directory}/chrome.log`);
    } finally {
      try { if (state) await cleanEnvironment(state); }
      finally { await fixture.close(); }
    }
    const after = await exampleBuildIdentity();
    const freshness = JSON.stringify(before) === JSON.stringify(after);
    if (!freshness) {
      verdict = "FAIL";
      process.exitCode = 1;
      results.push({ name: "build-freshness", status: "FAIL" });
    }
    await writeFile(`${directory}/manifest.json`, JSON.stringify({
      verdict, detail, results, cleanup: "PASS", screenshotReview: "pending",
      freshness,
    }, null, 2));
    process.stdout.write(`${verdict}: ${directory}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
