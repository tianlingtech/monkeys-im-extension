import assert from "node:assert/strict";
import { z } from "zod";
import { assertSameEnvironment } from "../dist/environment-ownership.js";

const Launch = z.object({ pid: z.number().int().min(2), ownerToken: z.uuid(),
  at: z.number().int().positive(), executable: z.string(), argv: z.array(z.string())
}).passthrough();
const Stopped = z.object({ phase: z.literal("cold-stopped"),
  at: z.number().int().positive(), state: z.record(z.string(), z.unknown()),
  allTrackedProcessesExited: z.literal(true) }).passthrough();

export function validateOwnedLaunch(current, rawLaunch, rawStopped, now = Date.now()) {
  const launch = Launch.parse(rawLaunch), stopped = Stopped.parse(rawStopped);
  assertSameEnvironment(current, stopped.state);
  assert.equal(launch.ownerToken, current.ownerToken, "Launch owner mismatch.");
  assert.equal(launch.executable, current.chromePath, "Launch executable mismatch.");
  assert.deepEqual(launch.argv, [`--user-data-dir=${current.profileDirectory}`,
    "--profile-directory=Default", "about:blank"], "Launch argv mismatch.");
  assert.ok(launch.at >= stopped.at && launch.at <= now, "Launch timestamp mismatch.");
  return launch;
}

export async function cleanupVerifiedProfile(current, ops) {
  const currentAlive = await ops.alive(current.pid);
  if (currentAlive) await ops.verifyChrome(current.pid, current);
  const rawLaunch = await ops.readLaunch();
  const launch = rawLaunch === undefined ? undefined
    : validateOwnedLaunch(current, rawLaunch, await ops.readStopped());
  const launchAlive = launch !== undefined && await ops.alive(launch.pid);
  if (launchAlive) await ops.verifyChrome(launch.pid, current);
  assert.ok(!(currentAlive && launchAlive && launch.pid !== current.pid),
    "Multiple live owned Chrome roots; refusing automatic cleanup.");
  const pid = launchAlive ? launch.pid : current.pid;
  const roots = await ops.findLiveRoots(current);
  assert.ok(roots.every(row => row.pid === pid),
    "Unrecorded live Chrome root uses this profile; refusing directory removal.");
  const state = pid === current.pid ? current : await ops.rebind(pid);
  if (currentAlive || launchAlive) await ops.verifyChrome(pid, state);
  await ops.cleanEnvironment(state);
  return { state, reboundForCleanup: pid !== current.pid,
    verifiedLaunch: launch, currentWasAlive: currentAlive, launchWasAlive: launchAlive };
}
