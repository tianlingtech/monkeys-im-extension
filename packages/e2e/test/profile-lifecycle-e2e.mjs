import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { startEnvironment } from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { exampleClient } from "../dist/example-needs-client.js";
import { ProfileLifecycleHarness } from "./profile-lifecycle-helpers.mjs";
import { profileLifecycleCases } from "./profile-lifecycle-cases.mjs";
import { finalizeProfileOwned } from "./profile-lifecycle-finalize.mjs";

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
const directory = ".e2e-test/runs/profile-lifecycle-fixed-" +
  new Date().toISOString().replace(/[:.]/g, "-");
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
const events = [], results = [];
let state, client, h;

async function run(test) {
  h.events = [];
  const startedAt = Date.now();
  let result;
  try { await test.run(h); result = { name: test.name, status: "PASS" }; }
  catch (error) { result = { name: test.name, status: "FAIL", detail: detail(error) }; }
  finally {
    try { await h.detach(); }
    catch (error) {
      h.events.push({ phase: "native-detach-error", error: detail(error) });
      result = { name: test.name, status: "FAIL", detail: detail(error) };
    }
    results.push(result);
    const evidence = { startedAt, finishedAt: Date.now(), result, events: h.events };
    events.push({ phase: "case", name: test.name, ...evidence });
    await writeFile(`${directory}/${test.name}.json`, JSON.stringify(evidence, null, 2));
    process.stdout.write(JSON.stringify(result) + "\n");
  }
}

try {
  state = await startEnvironment();
  await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
  client = await exampleClient(state.socketPath);
  h = new ProfileLifecycleHarness(state, client, directory);
  const runtime = await h.inventory("runtime-version");
  assert.equal(runtime.version, "0.8.0");
  const hello = await h.hello("runtime-hello");
  assert.equal(hello.tool_defs_version, "0.23.0");
  await writeFile(`${directory}/runtime.json`, JSON.stringify({ runtime, hello }, null, 2));
  const tests = only ? profileLifecycleCases.filter(row => only.split(",").includes(row.name))
    : profileLifecycleCases;
  assert.ok(tests.length > 0);
  for (const test of tests) await run(test);
} catch (error) {
  const failure = { name: "run-error", status: "FAIL", detail: detail(error) };
  results.push(failure); events.push({ phase: "run-error", ...failure });
} finally {
  try { await h?.detach(); }
  catch (error) { events.push({ phase: "final-native-detach-error", error: detail(error) }); }
  client?.close();
  const cleanup = await finalizeProfileOwned(state, directory, events);
  let freshness = "PASS";
  try { assert.deepEqual(await identity(), before); }
  catch (error) {
    freshness = "FAIL";
    results.push({ name: "freshness", status: "FAIL", detail: detail(error) });
  }
  const status = results.every(row => row.status === "PASS") && freshness === "PASS"
    && cleanup.cleanup === "PASS" && cleanup.evidence === "PASS" ? "PASS" : "FAIL";
  try {
    await writeFile(`${directory}/manifest.json`, JSON.stringify({ status, results,
      freshness, ...cleanup, target: "local-fresh", automaticUnknownCloseRetry: false,
    }, null, 2));
  } catch (error) {
    process.exitCode = 1;
    process.stderr.write(`Manifest write failed after cleanup: ${detail(error)}\n`);
  }
  if (status !== "PASS") process.exitCode = 1;
  process.stdout.write(JSON.stringify({ directory, status, ...cleanup, freshness }) + "\n");
}
