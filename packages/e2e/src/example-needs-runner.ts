import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, startEnvironment } from "./environment.js";
import { startExampleNeedsFixture } from "./example-needs-fixture.js";
import { Harness, type Case } from "./user-needs-harness.js";
import { SocketClient } from "./socket-client.js";
import { exampleClient } from "./example-needs-client.js";

type Result = { name: string; status: "PASS" | "FAIL"; detail?: string };
type Runtime = {
  client?: SocketClient;
  owned: boolean;
  tabs: number[];
};

export async function exampleBuildIdentity() {
  const files = ["packages/extension/dist/background.js",
    "packages/bridge/dist/index.js", "packages/tool-defs/dist/e2e-tools.js",
    "packages/tool-defs/dist/schemas.js"];
  const hashes = await Promise.all(files.map(async (file) => ({
    file, sha256: createHash("sha256").update(await readFile(file)).digest("hex"),
  })));
  return {
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    hashes,
  };
}

async function runCases(harness: Harness, cases: readonly Case[]) {
  const results: Result[] = [];
  for (const test of cases) {
    harness.evidence.length = 0;
    try {
      await harness.reset();
      await test.run(harness);
      results.push({ name: test.name, status: "PASS" });
    } catch (error) {
      const detail = error instanceof Error ? error.stack : String(error);
      results.push({ name: test.name, status: "FAIL", detail });
    }
    await writeFile(`${harness.directory}/${test.name}.json`,
      JSON.stringify(harness.evidence, null, 2));
    process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
  }
  return results;
}

async function execute(
  runtime: Runtime, origin: string, otherOrigin: string,
  directory: string, cases: readonly Case[],
) {
  const environment = await startEnvironment();
  runtime.owned = true;
  const client = await exampleClient(environment.socketPath);
  runtime.client = client;
  for (let index = 0; index < 2; index += 1) {
    const tab = z.object({ tabId: z.number().int().positive() })
      .parse(await client.request("tabs_create", {}));
    runtime.tabs.push(tab.tabId);
    await client.request("navigate", { tabId: tab.tabId, url: origin });
  }
  const harness = new Harness(client, runtime.tabs[0]!, runtime.tabs[1]!,
    origin, otherOrigin, directory, environment.pid);
  return await runCases(harness, cases);
}

async function cleanup(runtime: Runtime) {
  try {
    if (runtime.client && runtime.tabs.length > 0) {
      await runtime.client.request("tabs_close", { tabIds: runtime.tabs });
    }
  } finally {
    runtime.client?.close();
    if (runtime.owned) await cleanEnvironment();
  }
}

export async function runExampleNeedsCases(cases: readonly Case[]) {
  if (cases.length === 0) throw new Error("No acceptance cases configured.");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/example-needs-${stamp}`;
  await mkdir(directory, { recursive: true });
  const before = await exampleBuildIdentity();
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  const fixture = await startExampleNeedsFixture();
  let other: Awaited<ReturnType<typeof startExampleNeedsFixture>> | undefined;
  const runtime: Runtime = { owned: false, tabs: [] };
  let results: Result[] = [];
  let cleanupStatus = "FAIL";
  try {
    other = await startExampleNeedsFixture();
    results = await execute(runtime, fixture.origin, other.origin, directory, cases);
  } finally {
    try {
      await cleanup(runtime);
    } finally {
      const closed = await Promise.allSettled([fixture.close(), other?.close()]);
      const errors = closed.filter(result => result.status === "rejected");
      if (errors.length > 0) {
        throw new AggregateError(errors, "Fixture cleanup failed.");
      }
    }
    cleanupStatus = "PASS";
    const after = await exampleBuildIdentity();
    const fresh = JSON.stringify(before) === JSON.stringify(after);
    await writeFile(`${directory}/manifest.json`, JSON.stringify({
      target: "local-fresh", dataTier: "disposable", results,
      cleanup: cleanupStatus, freshness: fresh ? "PASS" : "FAIL",
      screenshotReview: "pending", mcpCoverage: "separate",
    }, null, 2));
    if (!fresh) throw new Error("Build changed during acceptance.");
    process.stdout.write(`Evidence: ${directory}\n`);
  }
  if (results.some(result => result.status === "FAIL")) process.exitCode = 1;
}
