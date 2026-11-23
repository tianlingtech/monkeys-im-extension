import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NetworkActivity } from "../src/observation/network-activity.js";
import { ReadNetworkRequestsInputSchema, WaitForInputSchema }
  from "@mie/tool-defs/schemas";
import { createChromeMock } from "./chrome-mock.js";

const startedAt = 1_800_000_000_000;
afterEach(() => vi.useRealTimers());
const start = (activity: NetworkActivity, id: string, url: string,
  extra: Record<string, unknown> = {}) => activity.collect(
  "Network.requestWillBeSent", { requestId: id, type: "Fetch",
    request: { url }, ...extra },
);

it("isolates pending diagnostics and preserves observed redirect hop timing", () => {
  vi.useFakeTimers(); vi.setSystemTime(startedAt);
  const activity = new NetworkActivity();
  start(activity, "media", "https://fixture/video", { type: "Media" });
  start(activity, "toolbar", "https://fixture/toolbar", { type: "Document" });
  const filtered = activity.watch({ excludeResourceTypes: ["Media"],
    excludeUrlPatterns: ["toolbar"] });
  const all = activity.watch();
  vi.advanceTimersByTime(50);
  start(activity, "api", "https://fixture/api");
  vi.advanceTimersByTime(25);
  activity.collect("Network.responseReceived", { requestId: "api", type: "XHR" });
  expect(filtered.pendingRequests()).toEqual({ pendingRequests: [{
    url: "https://fixture/api", urlTruncated: false, type: "XHR",
    typeTruncated: false, startedAt: startedAt + 50, elapsedMs: 25,
  }], pendingRequestsOmitted: 0 });
  expect(all.pendingRequests().pendingRequests).toHaveLength(3);
  start(activity, "api", "https://fixture/redirect");
  expect(filtered.pendingRequests().pendingRequests[0]).toMatchObject({
    url: "https://fixture/redirect", startedAt: startedAt + 75, elapsedMs: 0,
  });
  activity.collect("Network.loadingFailed", { requestId: "api" });
  expect(filtered.pendingRequests().pendingRequests).toEqual([]);
  expect(all.snapshot().inflight).toBe(2);
  filtered.dispose(); all.dispose();
});

it("bounds diagnostics and reports omitted requests without truncating filter inputs", () => {
  vi.useFakeTimers(); vi.setSystemTime(startedAt);
  const activity = new NetworkActivity();
  const url = `https://fixture/${"x".repeat(1200)}/exclude-me`;
  start(activity, "long", url, { type: "T".repeat(100) });
  for (let i = 0; i < 15; i++) {
    vi.advanceTimersByTime(1);
    start(activity, String(i), `https://fixture/${i}`);
  }
  const watcher = activity.watch();
  const result = watcher.pendingRequests();
  expect(result.pendingRequests).toHaveLength(10);
  expect(result.pendingRequestsOmitted).toBe(6);
  expect(result.pendingRequests[0]).toMatchObject({ url: url.slice(0, 512),
    urlTruncated: true, type: "T".repeat(64), typeTruncated: true,
    startedAt, elapsedMs: 15 });
  const excluded = activity.watch({ excludeUrlPatterns: ["exclude-me"] });
  expect(excluded.pendingRequests().pendingRequests[0]?.url).toBe("https://fixture/0");
  expect(excluded.pendingRequests().pendingRequestsOmitted).toBe(5);
  expect(JSON.stringify(result).length).toBeLessThan(10_000);
  watcher.dispose(); excluded.dispose();
});

it("removes finished and old navigation requests and rejects incomplete overflow data", () => {
  const activity = new NetworkActivity();
  start(activity, "old", "https://fixture/old", { frameId: "main", loaderId: "old" });
  start(activity, "new", "https://fixture/new", { frameId: "main", loaderId: "new" });
  activity.collect("Page.frameNavigated", { frame: { id: "main", loaderId: "new" } });
  const watcher = activity.watch();
  expect(watcher.pendingRequests().pendingRequests.map(row => row.url))
    .toEqual(["https://fixture/new"]);
  activity.collect("Network.loadingFinished", { requestId: "new" });
  expect(watcher.pendingRequests().pendingRequests).toEqual([]);
  for (let i = 0; i <= 10_000; i++) start(activity, String(i), "https://fixture/pending");
  expect(() => watcher.pendingRequests()).toThrow("exceeded its limit");
  watcher.dispose();
});

let mock: ReturnType<typeof createChromeMock>;
beforeEach(() => {
  vi.resetModules();
  mock = createChromeMock();
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 1, groupId: 4 }]);
  vi.stubGlobal("chrome", mock);
});
function emit(method: string, params: object) {
  mock.debugger.onEvent.emit({ tabId: 1 }, method, params);
}
function observed(id: string, url = `https://fixture/${id}`) {
  emit("Network.requestWillBeSent", { requestId: id, type: "Fetch",
    request: { method: "GET", url } });
}
async function network() {
  const { readNetworkRequests } = await import("../src/tools/observability.js");
  return async (extra: Record<string, unknown> = {}) => JSON.parse((
    await readNetworkRequests(ReadNetworkRequestsInputSchema.parse({ tabId: 1, ...extra }))
  ).content);
}

it("combines states and URL schemes before limit, with unchanged default/clear semantics", async () => {
  const read = await network(); await read();
  for (const [id, url] of [
    ["page", "https://fixture/keep"], ["failed", "https://fixture/fail"],
    ["pending", "https://fixture/pending"],
    ["extension", "CHROME-EXTENSION://id/keep.js"],
    ["data", "DATA:text/plain;base64," + "a".repeat(2000)],
  ]) observed(id!, url);
  for (const id of ["page", "extension", "data"]) {
    emit("Network.loadingFinished", { requestId: id });
  }
  emit("Network.loadingFailed", { requestId: "failed", errorText: "aborted" });
  observed("redirect", "https://fixture/old");
  emit("Network.requestWillBeSent", { requestId: "redirect", type: "Fetch",
    request: { method: "GET", url: "https://fixture/new" },
    redirectResponse: { status: 302 } });
  expect((await read()).entries).toHaveLength(7);
  const filtered = await read({ excludeExtensions: true, excludeDataUrls: true,
    states: ["finished", "failed"], limit: 1 });
  expect(filtered.entries.map((row: { requestId: string }) => row.requestId))
    .toEqual(["failed"]);
  expect(filtered.omitted).toBe(1);
  expect((await read({ states: ["redirected"] })).entries[0].url)
    .toBe("https://fixture/old");
  expect((await read({ states: ["pending"], urlPattern: "/pending" })).entries)
    .toHaveLength(1);
  expect((await read({ states: ["finished"], excludeExtensions: true,
    excludeDataUrls: true, clear: true })).entries).toHaveLength(1);
  expect((await read()).entries).toEqual([]);
});

it("validates filter boundaries without injecting new defaults into legacy requests", () => {
  const base = ReadNetworkRequestsInputSchema.parse({ tabId: 1 });
  for (const key of ["states", "excludeExtensions", "excludeDataUrls"]) {
    expect(base).not.toHaveProperty(key);
  }
  for (const extra of [{ states: [] }, { states: ["success"] },
    { states: Array(5).fill("pending") }, { excludeExtensions: "true" },
    { excludeDataUrls: 1 }]) {
    expect(ReadNetworkRequestsInputSchema.safeParse({ tabId: 1, ...extra }).success)
      .toBe(false);
  }
});

it("re-samples at timeout after a request completes between polling ticks", async () => {
  vi.useFakeTimers(); vi.setSystemTime(startedAt);
  const read = await network(); await read(); observed("pending");
  setTimeout(() => emit("Network.loadingFinished", { requestId: "pending" }), 149);
  const { waitFor } = await import("../src/tools/wait-for.js");
  const pending = waitFor(WaitForInputSchema.parse({ tabId: 1,
    state: "network_idle", timeoutMs: 150, idleMs: 500 }));
  await vi.advanceTimersByTimeAsync(150);
  expect(JSON.parse((await pending).content)).toMatchObject({ matched: false,
    timedOut: true, actual: { inflight: 0, idleForMs: 1, pendingRequests: [],
      pendingRequestsOmitted: 0 } });
});

it("reports newly started requests at the deadline and preserves successful shape", async () => {
  vi.useFakeTimers(); vi.setSystemTime(startedAt);
  const read = await network(); await read();
  setTimeout(() => observed("late"), 149);
  const { waitFor } = await import("../src/tools/wait-for.js");
  const pending = waitFor(WaitForInputSchema.parse({ tabId: 1,
    state: "network_idle", timeoutMs: 150, idleMs: 500 }));
  await vi.advanceTimersByTimeAsync(150);
  expect(JSON.parse((await pending).content).actual).toMatchObject({ inflight: 1,
    pendingRequests: [{ url: "https://fixture/late", startedAt: startedAt + 149,
      elapsedMs: 1 }], pendingRequestsOmitted: 0 });
  emit("Network.loadingFinished", { requestId: "late" });
  const success = waitFor(WaitForInputSchema.parse({ tabId: 1,
    state: "network_idle", timeoutMs: 300, idleMs: 100 }));
  await vi.advanceTimersByTimeAsync(150);
  expect(JSON.parse((await success).content)).toMatchObject({ matched: true });
  expect(Object.keys(JSON.parse((await success).content).actual).sort())
    .toEqual(["idleForMs", "inflight"]);
});

it("rejects timeout sampling errors instead of throwing out of the timer callback", async () => {
  vi.useFakeTimers();
  const read = await network(); await read(); observed("pending");
  setTimeout(() => mock.debugger.onDetach.emit({ tabId: 1 }, "test"), 149);
  const { waitFor } = await import("../src/tools/wait-for.js");
  const result = waitFor(WaitForInputSchema.parse({ tabId: 1,
    state: "network_idle", timeoutMs: 150 }));
  const rejection = expect(result).rejects.toThrow("Observation ended");
  await vi.advanceTimersByTimeAsync(150);
  await rejection;
});


it("does not mislabel an unobserved type as the excluded CDP Other type", () => {
  const activity = new NetworkActivity();
  activity.collect("Network.requestWillBeSent", { requestId: "unknown",
    request: { url: "https://fixture/unknown" } });
  start(activity, "other", "https://fixture/other", { type: "Other" });
  const watcher = activity.watch({ excludeResourceTypes: ["Other"] });
  expect(watcher.snapshot().inflight).toBe(1);
  expect(watcher.pendingRequests().pendingRequests).toMatchObject([
    { url: "https://fixture/unknown", type: "unknown", typeTruncated: false },
  ]);
  watcher.dispose();
});
