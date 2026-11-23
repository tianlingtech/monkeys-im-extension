import assert from "node:assert/strict";
import test from "node:test";
import { cleanupVerifiedProfile } from "./profile-lifecycle-owner-cleanup.mjs";

const state = { pid: 101, ownerToken: "11111111-1111-4111-8111-111111111111",
  tempRoot: "/owned", chromePath: "/chrome", profileDirectory: "/owned/profile",
  socketPath: "/owned/bridge.sock", cdpEndpointPath: "/owned/cdp.json" };
function fixture({ live = [], launch = false, roots, badPid, patch = {} } = {}) {
  const calls = [];
  const record = { pid: 202, ownerToken: state.ownerToken, at: Date.now() - 1000,
    executable: state.chromePath, argv: ["--user-data-dir=/owned/profile",
      "--profile-directory=Default", "about:blank"], ...patch };
  const stopped = { phase: "cold-stopped", at: Date.now() - 2000, state,
    allTrackedProcessesExited: true };
  const ops = {
    alive: async pid => live.includes(pid),
    verifyChrome: async pid => {
      calls.push(["verify", pid]);
      if (pid === badPid) throw new Error("PID command mismatch");
    },
    readLaunch: async () => launch ? record : undefined,
    readStopped: async () => stopped,
    findLiveRoots: async () => (roots ?? live).map(pid => ({ pid })),
    rebind: async pid => { calls.push(["rebind", pid]); return { ...state, pid }; },
    cleanEnvironment: async next => { calls.push(["cleanup", next.pid]); },
  };
  return { calls, ops, record, stopped };
}

test("cold stop plus launch failure cleans dead owner's residual directory", async () => {
  const f = fixture();
  const result = await cleanupVerifiedProfile(state, f.ops);
  assert.equal(result.state.pid, 101);
  assert.deepEqual(f.calls, [["cleanup", 101]]);
});

test("live cold Chrome with unavailable hello is rebound before cleanup", async () => {
  const f = fixture({ live: [202], launch: true });
  const result = await cleanupVerifiedProfile(state, f.ops);
  assert.equal(result.state.pid, 202); assert.equal(result.reboundForCleanup, true);
  assert.deepEqual(f.calls, [["verify", 202], ["rebind", 202],
    ["verify", 202], ["cleanup", 202]]);
});

test("exited recorded launch still allows residual cleanup", async () => {
  const f = fixture({ launch: true });
  await cleanupVerifiedProfile(state, f.ops);
  assert.deepEqual(f.calls, [["cleanup", 101]]);
});

test("live old PID command mismatch cannot rebind, kill, or remove", async () => {
  const f = fixture({ live: [101], badPid: 101 });
  await assert.rejects(cleanupVerifiedProfile(state, f.ops), /command mismatch/);
  assert.deepEqual(f.calls, [["verify", 101]]);
});

test("live recorded PID command mismatch cannot rebind, kill, or remove", async () => {
  const f = fixture({ live: [202], launch: true, badPid: 202 });
  await assert.rejects(cleanupVerifiedProfile(state, f.ops), /command mismatch/);
  assert.deepEqual(f.calls, [["verify", 202]]);
});

for (const [name, patch] of [
  ["owner", { ownerToken: "22222222-2222-4222-8222-222222222222" }],
  ["executable", { executable: "/wrong" }],
  ["argv", { argv: ["--user-data-dir=/other", "--profile-directory=Default", "about:blank"] }],
  ["timestamp", { at: 1 }],
]) test(`invalid launch ${name} refuses all cleanup mutation`, async () => {
  const f = fixture({ live: [202], launch: true, patch });
  await assert.rejects(cleanupVerifiedProfile(state, f.ops));
  assert.deepEqual(f.calls, []);
});

test("unrecorded live Chrome root prevents residual deletion", async () => {
  const f = fixture({ roots: [303] });
  await assert.rejects(cleanupVerifiedProfile(state, f.ops), /Unrecorded live Chrome root/);
  assert.deepEqual(f.calls, []);
});

test("two live Chrome roots refuse an ambiguous cleanup", async () => {
  const f = fixture({ live: [101, 202], launch: true });
  await assert.rejects(cleanupVerifiedProfile(state, f.ops), /Multiple live/);
  assert.ok(f.calls.every(row => row[0] === "verify"));
});

test("already adopted live PID cleans without another rebind", async () => {
  const f = fixture({ live: [202], launch: true });
  const result = await cleanupVerifiedProfile({ ...state, pid: 202 }, f.ops);
  assert.equal(result.reboundForCleanup, false);
  assert.ok(!f.calls.some(row => row[0] === "rebind"));
  assert.deepEqual(f.calls.at(-1), ["cleanup", 202]);
});
