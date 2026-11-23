import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, rename, rm, lstat, access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { readEnvironmentState, cleanEnvironment } from "../dist/environment.js";
import { assertSameEnvironment } from "../dist/environment-ownership.js";
import { readOwnedHello, delay } from "./profile-lifecycle-helpers.mjs";
import { cleanupVerifiedProfile, validateOwnedLaunch }
  from "./profile-lifecycle-owner-cleanup.mjs";

const run = promisify(execFile);
const [mode, directory] = z.tuple([z.enum(["status", "stop-preserve", "adopt", "cleanup"]),
  z.string().startsWith("/")]).parse(process.argv.slice(2));
const original = JSON.parse(await readFile(join(directory, "owned.json"), "utf8"));
const current = await readEnvironmentState();
assert.ok(current, "Global owned state must exist.");
assertSameEnvironment(original, current);
const marker = join(current.tempRoot, ".mie-e2e-owner");
const markerStat = await lstat(marker);
assert.ok(markerStat.isFile()); assert.equal(markerStat.uid, process.getuid());
assert.equal((await readFile(marker, "utf8")).trim(), current.ownerToken);

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code !== "ESRCH") throw error; return false; }
}
async function commandFor(pid) {
  const result = await run("ps", ["-p", String(pid), "-o", "command="]);
  return result.stdout.trim();
}
async function verifyChrome(pid, state) {
  assert.ok(Number.isSafeInteger(pid) && pid > 1 && alive(pid));
  const command = await commandFor(pid);
  assert.ok(command.startsWith(state.chromePath + " "), "PID executable mismatch.");
  assert.ok(hasProfileArgument(command, state.profileDirectory),
    "PID user-data-dir mismatch.");
  return command;
}
function hasProfileArgument(command, directory) {
  const argument = `--user-data-dir=${directory}`;
  const index = command.indexOf(argument);
  if (index < 0) return false;
  const tail = command[index + argument.length];
  return (index === 0 || /\s/.test(command[index - 1]))
    && (tail === undefined || /\s/.test(tail));
}
async function readLaunch() {
  try { return JSON.parse(await readFile(join(current.tempRoot, "launch-pid.json"), "utf8")); }
  catch (error) { if (error.code === "ENOENT") return undefined; throw error; }
}
async function readStopped() {
  return JSON.parse(await readFile(join(directory, "last-cold-stop.json"), "utf8"));
}
async function findLiveRoots(state) {
  const { stdout } = await run("ps", ["-axo", "pid=,command="]);
  return stdout.split("\n").flatMap(line => {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    return match && match[2].startsWith(state.chromePath + " ")
      && hasProfileArgument(match[2], state.profileDirectory)
      ? [{ pid: Number(match[1]), command: match[2] }] : [];
  });
}
async function rebind(pid) {
  await verifyChrome(pid, current);
  assert.deepEqual(await readEnvironmentState(), current,
    "Owned state changed while adopting PID.");
  const next = { ...current, pid };
  const statePath = fileURLToPath(new URL("../.state/environment.json", import.meta.url));
  const temporary = `${statePath}.lifecycle-${process.pid}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    assert.deepEqual(await readEnvironmentState(), current);
    await rename(temporary, statePath);
  } finally { await rm(temporary, { force: true }); }
  await writeFile(join(directory, "current-owned.json"), JSON.stringify(next, null, 2));
  return next;
}
async function descendants(pid) {
  const { stdout } = await run("ps", ["-axo", "pid=,ppid=,command="]);
  const rows = stdout.split("\n").flatMap(line => {
    const match = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), command: match[3] }] : [];
  });
  const ids = new Set([pid]);
  for (let count = -1; count !== ids.size;) {
    count = ids.size;
    for (const row of rows) if (ids.has(row.parent)) ids.add(row.pid);
  }
  return rows.filter(row => ids.has(row.pid));
}
async function status() {
  const live = alive(current.pid);
  return { phase: "status", at: Date.now(), pid: current.pid, alive: live,
    command: live ? await verifyChrome(current.pid, current) : null };
}
async function stopPreserve() {
  await verifyChrome(current.pid, current);
  const tracked = await descendants(current.pid);
  process.kill(current.pid, "SIGTERM");
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline && tracked.some(row => alive(row.pid))) await delay(100);
  const surviving = tracked.filter(row => alive(row.pid));
  assert.deepEqual(surviving, [], "Owned process tree did not exit; do not launch cold.");
  assertSameEnvironment(current, await readEnvironmentState());
  await access(current.profileDirectory);
  await assert.rejects(access(current.socketPath), { code: "ENOENT" });
  const result = { phase: "cold-stopped", at: Date.now(), state: current, tracked,
    allTrackedProcessesExited: true, userDataDirPreserved: true, bridgeSocketAbsent: true };
  await writeFile(join(directory, "lifecycle-current.json"), JSON.stringify(result, null, 2));
  await writeFile(join(directory, "last-cold-stop.json"), JSON.stringify(result, null, 2));
  return result;
}
async function adopt() {
  let pid = current.pid;
  let launch;
  if (!alive(pid)) {
    launch = validateOwnedLaunch(current, await readLaunch(), await readStopped());
    pid = launch.pid;
  }
  const command = await verifyChrome(pid, current);
  const hello = await readOwnedHello(current.socketPath);
  const expected = JSON.parse(await readFile(join(directory, "hello.json"), "utf8")).profile;
  assert.equal(hello.profile.id, expected.id); assert.equal(hello.profile.name, expected.name);
  await rebind(pid);
  const result = { phase: "online-adopted", at: Date.now(), previousPid: current.pid,
    pid, command, hello, launch };
  await writeFile(join(directory, `adoption-${Date.now()}.json`), JSON.stringify(result, null, 2));
  await writeFile(join(directory, "lifecycle-current.json"), JSON.stringify(result, null, 2));
  return result;
}

let result;
if (mode === "status") result = await status();
else if (mode === "stop-preserve") result = await stopPreserve();
else if (mode === "adopt") result = await adopt();
else {
  const cleanup = await cleanupVerifiedProfile(current, { alive, verifyChrome,
    readLaunch, readStopped, findLiveRoots, rebind, cleanEnvironment });
  assert.equal(await readEnvironmentState(), undefined);
  await assert.rejects(access(current.tempRoot), { code: "ENOENT" });
  assert.equal(alive(cleanup.state.pid), false);
  result = { phase: "cleaned", at: Date.now(), pid: cleanup.state.pid,
    pidAbsent: true, tempRootAbsent: true, stateAbsent: true,
    reboundForCleanup: cleanup.reboundForCleanup,
    verifiedLaunch: cleanup.verifiedLaunch };
}
process.stdout.write(JSON.stringify(result) + "\n");
