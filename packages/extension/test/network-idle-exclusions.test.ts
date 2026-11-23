import { afterEach, expect, it, vi } from "vitest";
import { NetworkActivity } from "../src/observation/network-activity.js";
import { WaitForInputSchema } from "@mie/tool-defs/schemas";

afterEach(() => vi.useRealTimers());
const request = (activity: NetworkActivity, id: string, type: string, url: string) =>
  activity.collect("Network.requestWillBeSent", { requestId: id, type,
    request: { url: `https://example.test/${url}` } });

it("isolates concurrent filters and ignores excluded request completions", () => {
  vi.useFakeTimers();
  const activity = new NetworkActivity();
  request(activity, "video", "Media", "video");
  request(activity, "chat", "Fetch", "chat/live");
  const filtered = activity.watch({ excludeResourceTypes: ["Media"],
    excludeUrlPatterns: ["chat/live"] });
  const unfiltered = activity.watch();
  request(activity, "api", "Fetch", "api");
  vi.advanceTimersByTime(500);
  expect(filtered.snapshot().inflight).toBe(1);
  activity.collect("Network.loadingFinished", { requestId: "api" });
  vi.advanceTimersByTime(300);
  activity.collect("Network.loadingFinished", { requestId: "video" });
  vi.advanceTimersByTime(200);
  expect(filtered.snapshot()).toEqual({ inflight: 0, idleForMs: 500 });
  expect(unfiltered.snapshot().inflight).toBe(1);
  expect(new NetworkActivity().snapshot().inflight).toBe(0);
  filtered.dispose(); unfiltered.dispose();
});

it("uses literal case-sensitive substrings and reclassifies redirects/types", () => {
  vi.useFakeTimers();
  const activity = new NetworkActivity();
  const filtered = activity.watch({ excludeResourceTypes: ["EventSource"],
    excludeUrlPatterns: ["/chat/*", "/Media"] });
  request(activity, "r", "Other", "events");
  expect(filtered.snapshot().inflight).toBe(1);
  activity.collect("Network.responseReceived", { requestId: "r", type: "EventSource" });
  expect(filtered.snapshot().inflight).toBe(0);
  request(activity, "r", "Fetch", "api");
  request(activity, "case", "Media", "media");
  request(activity, "literal", "Fetch", "chat/live");
  expect(filtered.snapshot().inflight).toBe(3);
  request(activity, "r", "Fetch", "Media/redirected");
  expect(filtered.snapshot().inflight).toBe(2);
  filtered.dispose();
});

it("starts a fresh idle window and rejects invalid exclusion options", () => {
  vi.useFakeTimers();
  const activity = new NetworkActivity();
  vi.advanceTimersByTime(1000);
  const watcher = activity.watch();
  expect(watcher.snapshot().idleForMs).toBe(0);
  activity.collect("Network.loadingFinished", { requestId: "unobserved" });
  vi.advanceTimersByTime(500);
  expect(watcher.snapshot().idleForMs).toBe(500);
  watcher.dispose();
  const base = { tabId: 1, state: "network_idle", timeoutMs: 1000 };
  for (const patch of [{ excludeResourceTypes: ["fetch-stream"] },
    { excludeUrlPatterns: [""] }, { excludeUrlPatterns: Array(21).fill("x") },
    { state: "url", expected: "x", excludeResourceTypes: [] }]) {
    expect(WaitForInputSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  }
});

it("retires old document streams at commit without losing new document requests", () => {
  vi.useFakeTimers();
  const activity = new NetworkActivity();
  const send = (id: string, frameId: string, loaderId: string) =>
    activity.collect("Network.requestWillBeSent", { requestId: id,
      frameId, loaderId, type: "Fetch", request: { url: "https://example.test/api" } });
  send("sse-old", "main", "old");
  send("iframe-old", "child", "child-old");
  send("new-doc", "main", "new");
  const watcher = activity.watch();
  activity.collect("Page.frameNavigated", { frame: { id: "main", loaderId: "new" } });
  expect(watcher.snapshot().inflight).toBe(1);
  activity.collect("Network.loadingFinished", { requestId: "new-doc" });
  vi.advanceTimersByTime(500);
  expect(watcher.snapshot()).toEqual({ inflight: 0, idleForMs: 500 });
  activity.collect("Network.loadingFailed", { requestId: "sse-old" });
  expect(watcher.snapshot().idleForMs).toBe(500);
  send("parent-live", "main", "new");
  send("child-old", "child", "child-old");
  send("child-new", "child", "child-new");
  activity.collect("Page.frameNavigated", {
    frame: { id: "child", loaderId: "child-new", parentId: "main" },
  });
  expect(watcher.snapshot().inflight).toBe(2);
  watcher.dispose();
});
