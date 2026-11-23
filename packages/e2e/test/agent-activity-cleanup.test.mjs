import assert from "node:assert/strict";
import test from "node:test";
import { closeActivityFixture } from "./agent-activity-cleanup.mjs";

test("evidence write rejection still closes the fixture exactly once", async () => {
  const calls = [];
  const results = [];
  const fixture = { audit: () => [], close: async () => { calls.push("close"); } };
  await closeActivityFixture(fixture, "/unused", results, async () => {
    calls.push("write"); throw new Error("Controlled evidence write failure");
  });
  assert.deepEqual(calls, ["write", "close"]);
  assert.equal(results.length, 1);
  assert.equal(results[0].name, "fixture-evidence");
  assert.equal(results[0].status, "FAIL");
  assert.match(results[0].detail, /Controlled evidence write failure/);
});

test("audit and close failures remain separate and both observable", async () => {
  const results = [];
  let closed = 0;
  const fixture = {
    audit: () => { throw new Error("Controlled audit failure"); },
    close: async () => { closed++; throw new Error("Controlled close failure"); },
  };
  await closeActivityFixture(fixture, "/unused", results, async () => {
    assert.fail("Writer must not run after audit failed");
  });
  assert.equal(closed, 1);
  assert.deepEqual(results.map(row => [row.name, row.status]),
    [["fixture-evidence", "FAIL"], ["fixture-cleanup", "FAIL"]]);
  assert.match(results[0].detail, /Controlled audit failure/);
  assert.match(results[1].detail, /Controlled close failure/);
});
