import assert from "node:assert/strict";
import { exec } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";
import { diagnosis, idle, paths, records, startRequest, success, untilRecord,
  type NetworkFixture } from "./network-feedback-helpers.js";

async function mixed(h: Harness) {
  const fetch = await startRequest(h, "/hold?id=mixed-fetch");
  await startRequest(h, "/sse?id=mixed-sse", "sse");
  await startRequest(h, "/hold?id=mixed-document", "frame");
  const all = await diagnosis(h);
  assert.equal(all.inflight, 3);
  assert.deepEqual(all.pendingRequests.map(row => row.type).sort(),
    ["Document", "EventSource", "Fetch"]);
  assert.ok(all.pendingRequests.every(row => !row.urlTruncated && !row.typeTruncated));
  assert.ok(all.pendingRequests.find(row => row.url === fetch.url)!.startedAt >=
    fetch.before);
  const excluded = await diagnosis(h, { excludeResourceTypes: ["EventSource"],
    excludeUrlPatterns: ["mixed-document"] });
  assert.equal(excluded.inflight, 1);
  assert.equal(excluded.pendingRequests[0]!.url, fetch.url);
  await success(h, { excludeResourceTypes: ["Fetch", "EventSource", "Document"] });
  await h.screenshot("network-mixed-diagnostics");
}

async function concurrent(h: Harness) {
  const a = await startRequest(h, "/hold?id=concurrent-a");
  const b = await startRequest(h, "/stream?id=concurrent-b");
  const [left, right] = await Promise.all([
    diagnosis(h, { excludeUrlPatterns: ["concurrent-a"] }),
    diagnosis(h, { excludeUrlPatterns: ["concurrent-b"] }),
  ]);
  assert.deepEqual(left.pendingRequests.map(row => row.url), [b.url]);
  assert.deepEqual(right.pendingRequests.map(row => row.url), [a.url]);
  assert.equal((await diagnosis(h)).inflight, 2);
}

async function bounded(h: Harness) {
  const long = `/hold?id=bounded-long&pad=${"x".repeat(1200)}`;
  const launchedAt = Date.now();
  await startRequest(h, long);
  await exec(h, `for (let i = 0; i < 12; i++) {
    window.networkFixture.start('/hold?id=bounded-' + i);
  } return true;`);
  const deadline = Date.now() + 2500;
  let count = 0;
  do {
    count = (await records(h, { states: ["pending"] })).entries.length;
    if (count === 13) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  assert.equal(count, 13);
  const actual = await diagnosis(h);
  assert.equal(actual.inflight, 13);
  assert.equal(actual.pendingRequests.length, 10);
  assert.equal(actual.pendingRequestsOmitted, 3);
  const first = actual.pendingRequests[0]!;
  assert.equal(first.url, `${h.origin}${long}`.slice(0, 512));
  assert.equal(first.urlTruncated, true);
  assert.ok(first.startedAt >= launchedAt);
  assert.ok(JSON.stringify(actual).length < 5000);
}

async function completion(h: Harness, fixture: NetworkFixture) {
  await startRequest(h, "/hold?id=completion-release");
  await startRequest(h, "/stream?id=completion-abort");
  await startRequest(h, "/hold?id=completion-retain");
  fixture.release("completion-release");
  await exec(h, `window.networkFixture.abort('completion-abort');
    window.networkFixture.start('/fail?id=completion-fail'); return true;`);
  for (const [id, state] of [["completion-release", "finished"],
    ["completion-abort", "failed"], ["completion-fail", "failed"]]) {
    await untilRecord(h, row => row.url.includes(`id=${id}`) && row.state === state);
  }
  const actual = await diagnosis(h);
  assert.equal(actual.inflight, 1);
  assert.ok(actual.pendingRequests[0]!.url.endsWith("id=completion-retain"));
}

async function redirect(h: Harness, fixture: NetworkFixture) {
  await startRequest(h, "/redirect?id=hop-old");
  const old = (await diagnosis(h)).pendingRequests[0]!;
  const releasedAt = Date.now();
  fixture.release("hop-old", "/hold?id=hop-new");
  await untilRecord(h, row => row.url.endsWith("/hold?id=hop-new")
    && row.state === "pending");
  const next = (await diagnosis(h)).pendingRequests[0]!;
  assert.equal(next.url, `${h.origin}/hold?id=hop-new`);
  assert.ok(next.startedAt >= releasedAt && next.startedAt > old.startedAt);
  await untilRecord(h, row => row.url.endsWith("/redirect?id=hop-old")
    && row.state === "redirected");
  fixture.release("hop-new");
  await success(h);
}

async function navigation(h: Harness) {
  await startRequest(h, "/sse?id=navigation", "sse");
  assert.deepEqual(paths(await diagnosis(h)), ["/sse"]);
  await h.reset();
  await success(h);
}

async function changedDuringWait(h: Harness, fixture: NetworkFixture) {
  await startRequest(h, "/hold?id=during-wait");
  const released = new Promise<number>((resolve, reject) => {
    setTimeout(() => {
      try { fixture.release("during-wait"); resolve(Date.now()); }
      catch (error) { reject(error); }
    }, 100);
  });
  const [actual, releasedAt] = await Promise.all([
    diagnosis(h, { ...idle, idleMs: 1000, timeoutMs: 400 }), released,
  ]);
  assert.equal(actual.inflight, 0);
  assert.deepEqual(actual.pendingRequests, []);
  assert.equal(actual.pendingRequestsOmitted, 0);
  h.evidence.push({ releasedAt, scope: "Change during wait, not exact deadline race" });
}

export function networkIdleCases(fixture: NetworkFixture): readonly Case[] {
  return [
    { name: "idle-mixed-types-and-exclusions", run: mixed },
    { name: "idle-concurrent-filter-isolation", run: concurrent },
    { name: "idle-bounded-and-long-url", run: bounded },
    { name: "idle-complete-fail-abort", run: h => completion(h, fixture) },
    { name: "idle-redirect-new-hop", run: h => redirect(h, fixture) },
    { name: "idle-navigation-clears", run: navigation },
    { name: "idle-change-during-wait", run: h => changedDuringWait(h, fixture) },
  ];
}
