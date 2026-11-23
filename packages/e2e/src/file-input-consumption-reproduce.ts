import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, readEnvironmentState,
  type EnvironmentState } from "./environment.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { exampleClient } from "./example-needs-client.js";
import { exec, refsFor } from "./example-needs-helpers.js";
import { Harness } from "./user-needs-harness.js";
import { diagnosticCdp } from "./browser-failure-observer.js";
import { startFileInputConsumptionFixture } from "./file-input-consumption-fixture.js";

const Metadata = z.object({ name: z.string(), size: z.number(), type: z.string(),
  lastModified: z.number() });
const Snapshot = z.object({ mode: z.string(), events: z.array(z.object({
  type: z.string(), trusted: z.boolean(), files: z.array(Metadata),
})), deliveries: z.array(z.object({ type: z.string(), files: z.array(Metadata) })),
originalConnected: z.boolean(), originalFiles: z.array(Metadata),
currentFiles: z.array(Metadata) });

async function reproduce(h: Harness, file: string, bytes: number, mode: string) {
  await h.raw("navigate", { url: `${h.origin}/?mode=${mode}` });
  const refs = await refsFor(h, { name: "Fixture file", exact: true });
  assert.equal(refs.length, 1);
  let result: unknown;
  let error: string | undefined;
  try { result = await h.raw("set_input_files", { backendNodeId: refs[0], files: [file] }); }
  catch (caught) { error = String(caught); }
  const state = Snapshot.parse(await exec(h, "return window.fileConsumptionSnapshot();"));
  await h.screenshot(`file-${mode}`);
  h.evidence.push({ mode, setInputFilesCalls: 1, result, error, snapshot: state });
  assert.deepEqual(state.events.map(event => event.type), ["input", "change"]);
  assert.ok(state.events.every(event => event.trusted));
  assert.equal(state.deliveries.length, 1);
  assert.deepEqual(state.deliveries[0]!.files.map(({ name, size }) => ({ name, size })),
    [{ name: "synthetic.txt", size: bytes }]);
  if (mode === "keep") {
    assert.equal(error, undefined);
    assert.equal(state.currentFiles.length, 1);
    return { name: "ordinary-retain", status: "PASS" };
  }
  assert.match(error ?? "", /File selection did not match the prechecked files/);
  assert.deepEqual(state.currentFiles, []);
  return { name: "change-clear-consumed-once", status: "FAIL", reproduced: true,
    detail: error, deliveries: state.deliveries.length };
}

async function main() {
  assert.deepEqual(process.argv.slice(2), ["--reproduce-current-build"]);
  const before = await exampleBuildIdentity();
  const directory = ".e2e-test/runs/file-input-consumption-baseline-" +
    new Date().toISOString().replace(/[:.]/g, "-");
  await mkdir(directory, { recursive: true });
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  let fixture: Awaited<ReturnType<typeof startFileInputConsumptionFixture>> | undefined;
  let state: EnvironmentState | undefined;
  let client: Awaited<ReturnType<typeof exampleClient>> | undefined;
  const results: unknown[] = [];
  let freshness = "NOT_CHECKED";
  let cleanup = "NOT_CREATED";
  try {
    fixture = await startFileInputConsumptionFixture();
    state = await startEnvironment();
    await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
    const native = await diagnosticCdp(state);
    try {
      const worker = await native.worker();
      const version = await native.evaluate(worker.sessionId,
        "chrome.runtime.getManifest().version");
      await writeFile(`${directory}/runtime.json`, JSON.stringify({ worker, version }));
      assert.equal(version, "0.6.0");
    } finally { native.close(); }
    const file = join(state.tempRoot, "synthetic.txt");
    const content = "Synthetic file event consumption fixture.\n";
    await writeFile(file, content, { mode: 0o600 });
    client = await exampleClient(state.socketPath);
    const tabId = z.number().parse((await client.request("tabs_create", {})).tabId);
    const h = new Harness(client, tabId, tabId, fixture.origin, fixture.origin,
      directory, state.pid);
    for (const mode of ["keep", "change-clear"]) {
      h.evidence.length = 0;
      try { results.push(await reproduce(h, file, Buffer.byteLength(content), mode)); }
      finally {
        await writeFile(`${directory}/${mode}.json`, JSON.stringify(h.evidence, null, 2));
      }
    }
    assert.ok(fixture.audit().every(row => row.method === "GET"));
    await writeFile(`${directory}/fixture.json`, JSON.stringify(fixture.audit(), null, 2));
    await client.request("tabs_close", { tabIds: [tabId] });
    await rm(file);
  } catch (error) {
    results.push({ name: "reproduction-error", status: "FAIL", detail: String(error) });
    process.exitCode = 1;
  } finally {
    client?.close();
    try {
      if (state) {
        try { await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
        finally { await cleanEnvironment(state); }
        assert.equal(await readEnvironmentState(), undefined);
        await assert.rejects(access(state.tempRoot), { code: "ENOENT" });
        const pid = state.pid;
        assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
        cleanup = "PASS";
      }
    } finally { await fixture?.close(); }
    try { assert.deepEqual(await exampleBuildIdentity(), before); freshness = "PASS"; }
    catch (error) {
      freshness = "FAIL";
      results.push({ name: "freshness-error", status: "FAIL", detail: String(error) });
      process.exitCode = 1;
    }
    await writeFile(`${directory}/manifest.json`, JSON.stringify({ results,
      freshness, cleanup, screenshotReview: "pending", automaticWriteRetry: false,
    }, null, 2));
    process.stdout.write(`${JSON.stringify({ directory, results, cleanup, freshness })}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
