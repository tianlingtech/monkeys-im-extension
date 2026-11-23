import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, startEnvironment } from "./environment.js";
import { SocketClient } from "./socket-client.js";
import { startUserNeedsFixture } from "./user-needs-fixture.js";
import { Harness } from "./user-needs-harness.js";
import { p0Cases } from "./user-needs-p0-cases.js";
import { requestCases } from "./user-needs-request-cases.js";

async function provenance(directory: string) {
  const files = ["packages/extension/dist/background.js",
    "packages/bridge/dist/index.js", "packages/tool-defs/dist/e2e-tools.js"];
  const hashes = [];
  for (const file of files) {
    const data = await readFile(file);
    hashes.push({ file, sha256: createHash("sha256").update(data).digest("hex") });
  }
  await writeFile(`${directory}/build.json`, JSON.stringify({
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    hashes, timestamp: new Date().toISOString(),
  }, null, 2));
}

async function runCases(h: Harness) {
  const results = [];
  for (const test of [...p0Cases, ...requestCases]) {
    h.evidence.length = 0;
    try {
      await h.reset();
      await test.run(h);
      results.push({ name: test.name, status: "PASS" });
    } catch (error) {
      const detail = error instanceof Error ? error.stack : String(error);
      results.push({ name: test.name, status: "FAIL", detail });
      process.exitCode = 1;
    }
    process.stdout.write(`${JSON.stringify(results.at(-1))}\n`);
    await writeFile(`${h.directory}/${test.name}.json`,
      JSON.stringify(h.evidence, null, 2));
  }
  await writeFile(`${h.directory}/manifest.json`, JSON.stringify({
    target: "local-fresh", dataTier: "disposable", results,
    screenshotReview: "pending", p1McpScreenshot: "delegated",
  }, null, 2));
}

async function main() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/user-needs-${stamp}`;
  await mkdir(directory, { recursive: true });
  await provenance(directory);
  const fixture = await startUserNeedsFixture();
  let other: Awaited<ReturnType<typeof startUserNeedsFixture>> | undefined;
  let client: SocketClient | undefined;
  let owned = false;
  const tabs: number[] = [];
  try {
    other = await startUserNeedsFixture();
    const environment = await startEnvironment();
    owned = true;
    client = await SocketClient.connect(environment.socketPath);
    for (let i = 0; i < 2; i += 1) {
      const tab = z.object({ tabId: z.number() })
        .parse(await client.request("tabs_create", {}));
      tabs.push(tab.tabId);
      await client.request("navigate", { tabId: tab.tabId, url: fixture.origin });
    }
    await runCases(new Harness(client, tabs[0]!, tabs[1]!, fixture.origin,
      other.origin, directory, environment.pid));
  } finally {
    try {
      if (client && tabs.length > 0) {
        await client.request("tabs_close", { tabIds: tabs });
      }
    } finally {
      client?.close();
      try {
        if (owned) await cleanEnvironment();
      } finally {
        await Promise.all([fixture.close(), other?.close()]);
      }
    }
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
