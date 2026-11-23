import assert from "node:assert/strict";
import { z } from "zod";
import { exec } from "./example-needs-helpers.js";
import type { Harness } from "./user-needs-harness.js";
import type { startNetworkFeedbackFixture } from "./network-feedback-fixture.js";

export type NetworkFixture = Awaited<ReturnType<typeof startNetworkFeedbackFixture>>;
export const Entry = z.object({ url: z.string(), requestId: z.string(),
  state: z.enum(["pending", "redirected", "finished", "failed"]),
  type: z.string(), receivedAt: z.number(),
  source: z.object({ sessionId: z.string(), targetId: z.string(),
    targetType: z.string() }).passthrough().optional(),
}).passthrough();
export const Pending = z.object({
  url: z.string().max(512), urlTruncated: z.boolean(),
  type: z.string().max(64), typeTruncated: z.boolean(),
  startedAt: z.number().int().positive(), elapsedMs: z.number().nonnegative(),
}).strict();
export const Actual = z.object({ inflight: z.number().int().nonnegative(),
  idleForMs: z.number().nonnegative(), pendingRequests: z.array(Pending).max(10),
  pendingRequestsOmitted: z.number().int().nonnegative(),
});
export const idle = { state: "network_idle", idleMs: 100, timeoutMs: 250 };

export async function records(h: Harness, args: Record<string, unknown> = {}) {
  const result = await h.json("read_network_requests", { limit: 200, ...args });
  return { ...result, entries: z.array(Entry).parse(result.entries) };
}

export async function untilRecord(h: Harness, match: (entry: z.infer<typeof Entry>)
  => boolean, args: Record<string, unknown> = {}) {
  const deadline = Date.now() + 2500;
  do {
    const snapshot = await records(h, args);
    const found = snapshot.entries.find(match);
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  throw new Error("Expected captured request state not observed.");
}

export async function startRequest(h: Harness, path: string, kind = "fetch") {
  const before = Date.now();
  await exec(h, `return window.networkFixture.start(${JSON.stringify(path)},
    ${JSON.stringify(kind)});`);
  const url = new URL(path, h.origin).href;
  const entry = await untilRecord(h, row => row.url.startsWith(url.slice(0, 512))
    && row.state === "pending");
  return { before, observedAt: Date.now(), entry, url };
}

export async function diagnosis(h: Harness, args: Record<string, unknown> = {}) {
  const before = Date.now();
  const result = await h.wait({ ...idle, ...args }, false);
  const after = Date.now();
  const actual = Actual.parse(result.actual);
  assert.equal(actual.pendingRequests.length + actual.pendingRequestsOmitted,
    actual.inflight);
  const times = actual.pendingRequests.map(row => row.startedAt);
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
  for (const row of actual.pendingRequests) {
    assert.ok(row.startedAt <= after);
    assert.ok(row.startedAt + row.elapsedMs >= before);
    assert.ok(row.startedAt + row.elapsedMs <= after);
  }
  h.evidence.push({ diagnosticClock: { before, after } });
  return actual;
}

export async function success(h: Harness, args: Record<string, unknown> = {}) {
  const result = await h.wait({ ...idle, timeoutMs: 2500, ...args });
  assert.equal("pendingRequests" in result.actual, false);
  assert.equal("pendingRequestsOmitted" in result.actual, false);
  return result;
}

export function paths(actual: z.infer<typeof Actual>) {
  return actual.pendingRequests.map(row => new URL(row.url).pathname).sort();
}
