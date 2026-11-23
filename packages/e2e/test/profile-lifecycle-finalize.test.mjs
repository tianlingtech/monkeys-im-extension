import assert from "node:assert/strict";
import test from "node:test";
import { finalizeProfileOwned } from "./profile-lifecycle-finalize.mjs";

test("log and evidence write failures cannot bypass owner cleanup", async () => {
  const calls = [], events = [];
  const result = await finalizeProfileOwned({ pid: 1, tempRoot: "/unused" },
    "/unused", events, {
      copyFile: async () => { calls.push("copy"); throw new Error("copy failure"); },
      cleanEnvironment: async () => { calls.push("cleanup"); },
      verify: async () => { calls.push("verify"); },
      writeFile: async () => { calls.push("write"); throw new Error("write failure"); },
    });
  assert.deepEqual(calls, ["copy", "cleanup", "verify", "write", "write"]);
  assert.equal(result.cleanup, "PASS"); assert.equal(result.evidence, "FAIL");
  assert.ok(events.some(row => row.phase === "events-write-error"));
});

test("cleanup failure still persists original evidence and cleanup error", async () => {
  const events = [{ phase: "original-proof", value: 42 }], writes = [];
  const result = await finalizeProfileOwned({ pid: 1, tempRoot: "/unused" },
    "/unused", events, {
      copyFile: async () => {},
      cleanEnvironment: async () => { throw new Error("cleanup failure"); },
      verify: async () => assert.fail("Do not claim cleanup verified after failure"),
      writeFile: async (path, content) => { writes.push({ path, value: JSON.parse(content) }); },
    });
  assert.equal(result.cleanup, "FAIL"); assert.equal(result.evidence, "PASS");
  assert.equal(writes[0].value[0].value, 42);
  assert.match(writes[0].value[1].error, /cleanup failure/);
  assert.equal(writes[1].value.pidAbsent, false);
});

test("log copy failure alone marks evidence failed while cleanup and writes succeed", async () => {
  const events = [], writes = [];
  let cleaned = false, verified = false;
  const result = await finalizeProfileOwned({ pid: 1, tempRoot: "/unused" },
    "/unused", events, {
      copyFile: async () => { throw new Error("Only log copy fails"); },
      cleanEnvironment: async () => { cleaned = true; },
      verify: async () => { verified = true; },
      writeFile: async (path, content) => { writes.push({ path, value: JSON.parse(content) }); },
    });
  assert.equal(cleaned, true); assert.equal(verified, true);
  assert.equal(result.cleanup, "PASS"); assert.equal(result.evidence, "FAIL");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].value[0].phase, "log-copy-error");
  assert.equal(writes[1].value.evidence, "FAIL");
});
