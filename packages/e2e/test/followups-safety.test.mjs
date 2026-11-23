import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { assertSameEnvironment } from "../dist/environment-ownership.js";
import { failureStatus } from "../dist/followups-outcome.js";

const child = fileURLToPath(new URL("./followups-safety-child.mjs", import.meta.url));
function run(scenario, target) {
  const result = spawnSync(process.execPath, [child, scenario, target], {
    encoding: "utf8", timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const line = result.stdout.split("\n").find(text => text.startsWith("SAFETY_RESULT="));
  assert.ok(line, result.stderr);
  return JSON.parse(line.slice("SAFETY_RESULT=".length));
}

test("start rejection never cleans another owner's environment", () => {
  const result = run("start-rejected", "run-followups-lifecycle");
  assert.deepEqual(result.cleanups, []);
});
test("real cleanup function rejects replaced state before filesystem mutation", () => {
  const result = run("real-cleanup-guard", "environment");
  assert.match(result.guardError, /Refusing cleanup of a different E2E environment/);
});
test("changed environment identity is refused; same owner restart pid is allowed", () => {
  const state = {ownerToken:"owner",tempRoot:"root",profileDirectory:"profile",
    socketPath:"socket",cdpEndpointPath:"cdp",chromePath:"chrome",pid:1};
  assert.doesNotThrow(() => assertSameEnvironment(state, {...state,pid:2}));
  for(const key of ["ownerToken","tempRoot","profileDirectory","socketPath"]) {
    assert.throws(() => assertSameEnvironment(state, {...state,[key]:"other"}));
  }
  const result = run("state-replaced", "run-followups-lifecycle");
  assert.deepEqual(result.cleanups, []);
  assert.equal(result.current.ownerToken, "other-owner");
});
test("audit loss is FAIL with nonzero process exit", () => {
  const result = run("audit-loss", "run-followups-lifecycle");
  assert.equal(result.manifests[0].results[0].status, "FAIL");
  assert.equal(failureStatus(new assert.AssertionError({message:"lost audit"})), "FAIL");
});
test("known connection failure is BLOCKED with nonzero process exit", () => {
  const result = run("infrastructure", "run-followups-lifecycle");
  assert.equal(result.manifests[0].results[0].status, "BLOCKED");
});
test("restart failure cleans only the same owned environment with its new pid", () => {
  const result = run("restart-failed", "run-followups-lifecycle");
  assert.deepEqual(result.cleanups, [{expectedPid:1,actualPid:99}]);
});
test("navigation case failure exits nonzero", () => {
  const result = run("navigation-fail", "run-followups-navigation");
  assert.equal(result.manifests[0].verdict, "FAIL");
});
test("navigation evidence failure cannot leave a PASS manifest", () => {
  const result = run("navigation-evidence", "run-followups-navigation");
  assert.equal(result.manifests[0].verdict, "FAIL");
  assert.match(result.manifests[0].detail, /Evidence read failed/);
  assert.equal(result.cleanups.length, 1);
});
for(const target of ["lifecycle", "navigation"]) {
  test(`${target} build mismatch cannot exit as PASS`, () => {
    const result = run(`${target}-freshness`, `run-followups-${target}`);
    assert.equal(result.manifests[0].freshness, false);
    assert.ok(result.manifests[0].results.some(item =>
      item.name === "build-freshness" && item.status === "FAIL"));
  });
}
test("second fixture listen failure closes the first fixture", () => {
  const result = run("second-fixture", "run-followups-e2e");
  assert.equal(result.fixtureCloses, 1);
  assert.equal(result.starts, 0);
});
test("second profile connection failure still cleans that owned profile", () => {
  const result = run("isolated-connect", "run-followups-e2e");
  assert.deepEqual(result.cleanups, [{expectedPid:1,actualPid:1},
    {expectedPid:2,actualPid:2}]);
  assert.equal(result.fixtureCloses, 2);
});
