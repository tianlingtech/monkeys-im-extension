import { beforeEach, describe, expect, it, vi } from "vitest";

import { NetworkBuffer } from "../src/observation/network-buffer.js";
import { networkSummary } from "../src/observation/events.js";
import type { ChildSource } from "../src/observation/child-source.js";
import { createChromeMock } from "./chrome-mock.js";

const multipart = (boundary: string) => `multipart/form-data; boundary=${boundary}`;

function request(
  buffer: NetworkBuffer, headers: Record<string, string> = {},
  redirect = false, source?: ChildSource, requestId = "r",
) {
  buffer.collect("Network.requestWillBeSent", {
    requestId, request: { method: "POST", url: "https://fixture/request",
      hasPostData: true, headers },
    ...(redirect ? { redirectResponse: { status: 307 },
      redirectHasExtraInfo: true } : {}),
  }, source);
}

function extra(
  buffer: NetworkBuffer, headers: Record<string, string>, source?: ChildSource,
) {
  buffer.collect("Network.requestWillBeSentExtraInfo", {
    requestId: "r", headers,
  }, source);
}

function response(buffer: NetworkBuffer, source?: ChildSource) {
  buffer.collect("Network.responseReceived", {
    requestId: "r", hasExtraInfo: true,
    response: { status: 200, mimeType: "text/plain" },
  }, source);
}

it.each([
  { limit: "header count", count: 64, size: 1 },
  { limit: "serialized output", count: 4, size: 1500 },
])("restores final-hop metadata beyond the public $limit limit", ({ count, size }) => {
  const buffer = new NetworkBuffer();
  request(buffer, { "Content-Type": multipart("first") });
  extra(buffer, { "Content-Type": multipart("first") });
  request(buffer, {}, true);
  const initial = buffer.entries[1]!.capture!;
  extra(buffer, {
    ...Object.fromEntries(Array.from({ length: count }, (_, i) =>
      [`X-${i}`, "x".repeat(size)])),
    "cOnTeNt-TyPe": multipart("final"),
  });
  response(buffer);
  const current = buffer.entries[1]!;
  expect(current.capture).toEqual({ id: initial.id, hasPostData: true,
    contentType: "multipart/form-data", multipartContentType: multipart("final") });
  expect(current.capture).not.toBe(initial);
  expect(current.requestHeaders?.values["cOnTeNt-TyPe"]).toBeUndefined();
  expect(current.requestHeaders!.omitted).toBeGreaterThanOrEqual(1);
});

it.each(["early", "late"])(
  "keeps different multipart boundaries on their matched hops with %s extras",
  (timing) => {
    const buffer = new NetworkBuffer();
    if (timing === "early") extra(buffer, { "Content-Type": multipart("first") });
    request(buffer);
    if (timing === "early") extra(buffer, { "Content-Type": multipart("second") });
    request(buffer, {}, true);
    if (timing === "late") {
      extra(buffer, { "Content-Type": multipart("first") });
      expect(buffer.entries[1]!.capture?.multipartContentType).toBeUndefined();
      extra(buffer, { "Content-Type": multipart("second") });
    }
    response(buffer);
    expect(buffer.entries.map((entry) => entry.capture?.multipartContentType))
      .toEqual([multipart("first"), multipart("second")]);
  },
);

it("isolates root and child MIME metadata sharing a request ID", () => {
  const buffer = new NetworkBuffer();
  const child: ChildSource = { sessionId: "worker", targetId: "target",
    targetType: "worker", parentSessionId: null };
  request(buffer);
  request(buffer, {}, false, child);
  extra(buffer, { "Content-Type": multipart("child") }, child);
  extra(buffer, { "Content-Type": "application/octet-stream" });
  response(buffer, child);
  response(buffer);
  expect(buffer.entries.map((entry) => entry.capture?.contentType))
    .toEqual(["application/octet-stream", "multipart/form-data"]);
  expect(buffer.entries[1]!.capture?.multipartContentType).toBe(multipart("child"));
});

it("sanitizes request metadata before retaining an unmatched extra", () => {
  const buffer = new NetworkBuffer();
  extra(buffer, { "Content-Type": "multipart/form-data; boundary=Bearer fake-secret",
    Authorization: "private-auth" });
  const chains = (buffer as unknown as { chains: Map<string, unknown> }).chains;
  const queued = JSON.stringify([...chains.values()]);
  expect(queued).not.toContain("fake-secret");
  expect(queued).not.toContain("private-auth");
  request(buffer);
  response(buffer);
  expect(buffer.entries[0]!.capture?.multipartContentType)
    .toBe("multipart/form-data; boundary=Bearer [REDACTED]");
});

it.each(["", "text/plain Bearer fake-secret", "application/octet-stream"])(
  "replaces stale base MIME and boundary with the actual Content-Type %s",
  (type) => {
    const buffer = new NetworkBuffer();
    request(buffer, { "Content-Type": multipart("old") });
    extra(buffer, { "Content-Type": type });
    response(buffer);
    const capture = buffer.entries[0]!.capture!;
    expect(capture.contentType).toBe(type === "application/octet-stream" ? type : "");
    expect(capture.multipartContentType).toBeUndefined();
    expect(JSON.stringify(buffer.entries)).not.toContain("fake-secret");
  },
);

it("preserves base MIME metadata when ExtraInfo contains no Content-Type", () => {
  const buffer = new NetworkBuffer();
  request(buffer, { "Content-Type": multipart("base") });
  extra(buffer, { Actual: "header" });
  response(buffer);
  expect(buffer.entries[0]!.capture?.multipartContentType).toBe(multipart("base"));
});

it("consumes evicted-hop metadata without reviving or applying it to a later hop", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  for (let index = 0; index < 500; index += 1) {
    const requestId = `other-${index}`;
    request(buffer, {}, false, undefined, requestId);
    buffer.collect("Network.responseReceived", { requestId, hasExtraInfo: false,
      response: { status: 200 } });
    buffer.collect("Network.loadingFinished", { requestId });
  }
  request(buffer, {}, true);
  response(buffer);
  extra(buffer, { "Content-Type": multipart("evicted") });
  expect(buffer.entries.filter((entry) => entry.requestId === "r")).toHaveLength(1);
  expect(buffer.entries.at(-1)!.capture?.multipartContentType).toBeUndefined();
  extra(buffer, { "Content-Type": multipart("current") });
  expect(buffer.entries.at(-1)!.capture?.multipartContentType).toBe(multipart("current"));
});

it("does not apply retired metadata after clear and request ID reuse", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  extra(buffer, { "Content-Type": multipart("retired") });
  buffer.read(() => true, 100, true, networkSummary);
  request(buffer, { "Content-Type": "application/json" });
  response(buffer);
  extra(buffer, { "Content-Type": multipart("late") });
  expect(buffer.entries[0]!.capture?.contentType).toBe("application/json");
  expect(buffer.entries[0]!.capture?.multipartContentType).toBeUndefined();
});

describe("network detail capture identity", () => {
  let mock: ReturnType<typeof createChromeMock>;
  let collector: typeof import("../src/observation/collector.js").observationCollector;

  beforeEach(async () => {
    vi.resetModules();
    mock = createChromeMock();
    vi.stubGlobal("chrome", mock);
    collector = (await import("../src/observation/collector.js")).observationCollector;
  });

  it("keeps a pending detail valid when metadata replaces the same capture ID", async () => {
    const state = await collector.observe(1, "network");
    request(state.network);
    const detail = await collector.networkRequest(1, "r");
    response(state.network);
    extra(state.network, { "Content-Type": multipart("actual") });
    const current = detail.assertCurrent();
    expect(current.capture?.multipartContentType).toBe(multipart("actual"));
    expect(current.capture).not.toBe(detail.entry.capture);
    expect(current.capture?.id).toBe(detail.entry.capture?.id);
  });

  it.each(["redirect", "clear", "missing-id"])(
    "rejects a pending detail after %s", async (action) => {
      const state = await collector.observe(1, "network");
      request(state.network);
      if (action === "missing-id") {
        state.network.updateLast(() => true, { capture: undefined });
      }
      const detail = await collector.networkRequest(1, "r");
      if (action === "redirect") request(state.network, {}, true);
      if (action === "clear") state.network.read(() => true, 100, true, networkSummary);
      expect(() => detail.assertCurrent()).toThrow(/expired/);
    },
  );

  it("rejects a replaced child session even when its request ID is reused", async () => {
    const attach = () => mock.debugger.onEvent.emit({ tabId: 1 },
      "Target.attachedToTarget", { sessionId: "child", waitingForDebugger: false,
        targetInfo: { targetId: "worker", type: "worker", url: "" } });
    const emitRequest = () => mock.debugger.onEvent.emit(
      { tabId: 1, sessionId: "child" }, "Network.requestWillBeSent", {
        requestId: "r", request: { method: "POST", url: "https://fixture/child",
          hasPostData: true, headers: { "Content-Type": "text/plain" } },
      });
    attach();
    await collector.observe(1, "network", true);
    emitRequest();
    const detail = await collector.networkRequest(1, "r", "child");
    mock.debugger.onEvent.emit({ tabId: 1 }, "Target.detachedFromTarget", {
      sessionId: "child",
    });
    attach();
    await collector.observe(1, "network", true);
    emitRequest();
    expect(() => detail.assertCurrent()).toThrow(/expired/);
    const replacement = await collector.networkRequest(1, "r", "child");
    expect(replacement.assertCurrent().capture?.id).not.toBe(detail.entry.capture?.id);
  });
});
