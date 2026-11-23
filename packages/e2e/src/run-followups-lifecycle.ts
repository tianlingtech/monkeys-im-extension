import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, startEnvironment, type EnvironmentState }
  from "./environment.js";
import { exampleClient } from "./example-needs-client.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { enableNativeDiagnostics } from "./followups-native.js";
import { restartOwned } from "./followups-restart.js";
import { failureStatus, TestInfrastructureUnavailable } from "./followups-outcome.js";
import { WindowlessCdp } from "./windowless-cdp.js";

const extension = "chrome-extension://lbgaeeehmhdbijkgjbeibnnbfonaafde/";
const Records = z.object({ closedTabs: z.array(z.object({ auditId: z.string() })) });
type Client = Awaited<ReturnType<typeof exampleClient>>;

async function seed(client: Client) {
  const sessionId = randomUUID();
  const tab = await client.request("tabs_create", { sessionId });
  await client.request("tabs_close", { tabIds: [tab.tabId], sessionId });
  return Records.parse(await client.request("tabs_context", { includeClosed: true }));
}

async function native(state: EnvironmentState) {
  const lines = (await readFile(`${state.profileDirectory}/DevToolsActivePort`,
    "utf8")).trim().split("\n");
  return WindowlessCdp.connect(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
}

async function stopWorker(cdp: WindowlessCdp, client: Client,
  baseline: z.infer<typeof Records>) {
  const created = await cdp.send("Target.createTarget", {
    url: `${extension}options.html`,
  });
  const attached = await cdp.send("Target.attachToTarget", {
    targetId: created.targetId, flatten: true,
  });
  const sessionId = z.string().parse(attached.sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("ServiceWorker.enable", {}, sessionId);
  const deadline = Date.now() + 3000;
  let versionId: string | undefined;
  while (!versionId && Date.now() < deadline) {
    const events = z.array(z.object({ message: z.object({
      method: z.string().optional(), params: z.object({ versions: z.array(z.object({
        versionId: z.string(), scriptURL: z.string(), runningStatus: z.string(),
      })).optional() }).optional(),
    }).optional() }).passthrough()).parse(cdp.trace);
    versionId = events.flatMap(event => event.message?.params?.versions ?? [])
      .find(version => version.scriptURL === `${extension}background.js`
        && version.runningStatus === "running")?.versionId;
    if (!versionId) await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!versionId) {
    throw new TestInfrastructureUnavailable("No service worker version observed.");
  }
  await cdp.send("ServiceWorker.stopWorker", { versionId }, sessionId);
  await cdp.evaluate(sessionId,
    "chrome.runtime.sendMessage({type:'profile_get'})");
  await new Promise(resolve => setTimeout(resolve, 2000));
  const after = Records.parse(await client.request("tabs_context", {
    includeClosed: true,
  }));
  assert.deepEqual(after.closedTabs.map(entry => entry.auditId),
    baseline.closedTabs.map(entry => entry.auditId));
  return { versionId, after };
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/followups-lifecycle-${stamp}`;
  await mkdir(directory, { recursive: true });
  await enableNativeDiagnostics();
  const build = await exampleBuildIdentity();
  await writeFile(`${directory}/build.json`, JSON.stringify(build, null, 2));
  let state: EnvironmentState | undefined;
  let client: Client | undefined;
  let cdp: WindowlessCdp | undefined;
  const results: Array<{ name: string; status: string; [key: string]: unknown }> = [];
  let failure: string | undefined;
  try {
    state = await startEnvironment();
    client = await exampleClient(state.socketPath);
    const baseline = await seed(client);
    assert.ok(baseline.closedTabs.length > 0);
    cdp = await native(state);
    try {
      const evidence = await stopWorker(cdp, client, baseline);
      results.push({ name: "worker-stop-preserves-audit", status: "PASS", evidence });
    } catch (error) {
      results.push({ name: "worker-stop-preserves-audit", status: failureStatus(error),
        error: String(error) });
      process.exitCode = 1;
    }
    await writeFile(`${directory}/native.json`, JSON.stringify(cdp.trace, null, 2));
    cdp.close(); cdp = undefined;
    client.close(); client = undefined;
    state = await restartOwned(state);
    client = await exampleClient(state.socketPath);
    const after = Records.parse(await client.request("tabs_context", {
      includeClosed: true,
    }));
    assert.deepEqual(after.closedTabs, []);
    results.push({ name: "same-profile-browser-restart-clears", status: "PASS",
      profileDirectory: state.profileDirectory, baseline, after });
  } catch (error) {
    failure = String(error);
    process.exitCode = 1;
    throw error;
  } finally {
    cdp?.close(); client?.close();
    try {
      if (state) await copyFile(`${state.tempRoot}/chrome.log`,
        `${directory}/chrome.log`);
    } finally { if (state) await cleanEnvironment(state); }
    const freshness = JSON.stringify(build)
      === JSON.stringify(await exampleBuildIdentity());
    if (!freshness) {
      results.push({ name: "build-freshness", status: "FAIL" });
      process.exitCode = 1;
    }
    const verdict = failure || results.some(result => result.status === "FAIL")
      ? "FAIL" : results.some(result => result.status === "BLOCKED")
        ? "BLOCKED" : "PASS";
    await writeFile(`${directory}/manifest.json`, JSON.stringify({ results,
      verdict, failure, cleanup: state ? "PASS" : "NOT_OWNED", freshness,
    }, null, 2));
    process.stdout.write(`${JSON.stringify(results)}\nEvidence: ${directory}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
