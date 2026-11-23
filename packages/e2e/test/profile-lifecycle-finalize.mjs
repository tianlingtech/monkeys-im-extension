import assert from "node:assert/strict";
import { copyFile, writeFile, access } from "node:fs/promises";
import { cleanEnvironment, readEnvironmentState } from "../dist/environment.js";

const defaults = { copyFile, writeFile, cleanEnvironment,
  verify: async state => {
    assert.equal(await readEnvironmentState(), undefined);
    await assert.rejects(access(state.tempRoot), { code: "ENOENT" });
    assert.throws(() => process.kill(state.pid, 0), { code: "ESRCH" });
  } };

export async function finalizeProfileOwned(state, directory, events, overrides = {}) {
  const ops = { ...defaults, ...overrides };
  let cleanup = "NOT_CREATED";
  let evidence = "PASS";
  if (state) {
    try { await ops.copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`); }
    catch (error) {
      evidence = "FAIL";
      events.push({ phase: "log-copy-error", error: String(error) });
    }
    try {
      await ops.cleanEnvironment(state); await ops.verify(state); cleanup = "PASS";
    } catch (error) {
      cleanup = "FAIL";
      events.push({ phase: "cleanup-error", error: String(error) });
    }
  }
  try { await ops.writeFile(`${directory}/events.json`, JSON.stringify(events, null, 2)); }
  catch (error) {
    evidence = "FAIL"; events.push({ phase: "events-write-error", error: String(error) });
  }
  try {
    await ops.writeFile(`${directory}/cleanup.json`, JSON.stringify({ cleanup, evidence,
      pid: state?.pid, pidAbsent: cleanup === "PASS", tempRootAbsent: cleanup === "PASS",
      stateAbsent: cleanup === "PASS" }, null, 2));
  } catch (error) {
    evidence = "FAIL"; events.push({ phase: "cleanup-receipt-error", error: String(error) });
  }
  return { cleanup, evidence };
}
