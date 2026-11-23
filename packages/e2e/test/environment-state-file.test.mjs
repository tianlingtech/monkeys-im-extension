import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  cleanEnvironment, readEnvironmentState, startEnvironment,
} from "../dist/environment.js";

async function fixture(t) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mie-e2e-state-test-"));
  t.after(() => rm(tempRoot, { recursive: true, force: true }));
  const slotRoot = await mkdtemp(path.join(os.tmpdir(), "mie-state-slot-test-"));
  t.after(() => rm(slotRoot, { recursive: true, force: true }));
  const stateFile = path.join(slotRoot, "state.json");
  const state = {
    cdpEndpointPath: path.join(tempRoot, "cdp.json"),
    chromePath: process.execPath,
    ownerToken: randomUUID(),
    pid: process.pid,
    profileDirectory: path.join(tempRoot, "profile"),
    socketPath: path.join(tempRoot, "bridge.sock"),
    tempRoot,
  };
  await writeFile(path.join(tempRoot, ".mie-e2e-owner"), state.ownerToken);
  await writeFile(stateFile, JSON.stringify(state));
  return { state, stateFile };
}

test("all public operations reject relative or empty state paths", async () => {
  for (const stateFile of ["", "relative-state.json"]) {
    await assert.rejects(readEnvironmentState(stateFile));
    await assert.rejects(cleanEnvironment(undefined, stateFile));
    await assert.rejects(startEnvironment(stateFile));
  }
});

test("explicit slots preserve independent state and ownership checks", async t => {
  const a = await fixture(t), b = await fixture(t);
  const originalA = await readFile(a.stateFile, "utf8");
  await assert.rejects(cleanEnvironment(a.state, b.stateFile),
    /different E2E environment/);
  assert.deepEqual(await readEnvironmentState(a.stateFile), a.state);
  assert.deepEqual(await readEnvironmentState(b.stateFile), b.state);
  await cleanEnvironment(b.state, b.stateFile);
  assert.equal(await readEnvironmentState(b.stateFile), undefined);
  await assert.rejects(access(b.state.tempRoot), { code: "ENOENT" });
  assert.equal(await readFile(a.stateFile, "utf8"), originalA);
  assert.deepEqual(await readEnvironmentState(a.stateFile), a.state);
  await cleanEnvironment(a.state, a.stateFile);
  await assert.rejects(access(a.state.tempRoot), { code: "ENOENT" });
});

test("start checks the selected slot before any browser preparation", async t => {
  const a = await fixture(t), b = await fixture(t);
  const originalA = await readFile(a.stateFile, "utf8");
  await writeFile(b.stateFile, "not-json");
  await assert.rejects(startEnvironment(b.stateFile), SyntaxError);
  assert.equal(await readFile(a.stateFile, "utf8"), originalA);
  assert.equal(await readFile(b.stateFile, "utf8"), "not-json");
});

test("explicit cleanup still rejects a mismatched owner marker", async t => {
  const a = await fixture(t);
  await writeFile(path.join(a.state.tempRoot, ".mie-e2e-owner"), randomUUID());
  await assert.rejects(cleanEnvironment(a.state, a.stateFile),
    /ownership token does not match/);
  assert.deepEqual(await readEnvironmentState(a.stateFile), a.state);
});

test("omitting the selector retains the original default read path", async () => {
  const stateFile = new URL("../.state/environment.json", import.meta.url);
  assert.deepEqual(await readEnvironmentState(),
    await readEnvironmentState(fileURLToPath(stateFile)));
});
