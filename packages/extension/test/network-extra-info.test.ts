import { expect, it } from "vitest";

import { NetworkBuffer } from "../src/observation/network-buffer.js";
import { networkSummary } from "../src/observation/events.js";
import type { ChildSource } from "../src/observation/child-source.js";

function request(
  buffer: NetworkBuffer, id = "r", options: object = {}, source?: ChildSource,
) {
  buffer.collect("Network.requestWillBeSent", {
    requestId: id, request: { method: "POST", url: "https://fixture/request",
      headers: { "Content-Type": "application/json", Base: "request" } },
    ...options,
  }, source);
}

function response(
  buffer: NetworkBuffer, hasExtraInfo = true, id = "r", source?: ChildSource,
) {
  buffer.collect("Network.responseReceived", { requestId: id, hasExtraInfo,
    response: { status: 200, mimeType: "text/plain", headers: { Base: "response" } },
  }, source);
}

function extra(
  buffer: NetworkBuffer, direction: "request" | "response", label: string,
  id = "r", source?: ChildSource, headers?: Record<string, string>,
) {
  buffer.collect(direction === "request" ? "Network.requestWillBeSentExtraInfo"
    : "Network.responseReceivedExtraInfo", {
    requestId: id, statusCode: 304,
    headers: headers ?? { Hop: label, Cookie: "private-cookie" },
  }, source);
}

it("correlates redirected headers even after the preceding summary was evicted", () => {
  const buffer = new NetworkBuffer();
  request(buffer, "slow");
  for (let index = 0; index < 500; index += 1) {
    const id = `other-${index}`;
    request(buffer, id);
    response(buffer, false, id);
    buffer.collect("Network.loadingFinished", { requestId: id });
  }
  request(buffer, "slow", { redirectHasExtraInfo: true,
    redirectResponse: { status: 307 } });
  response(buffer, true, "slow");
  buffer.collect("Network.loadingFinished", { requestId: "slow" });
  for (const hop of ["old", "current"]) {
    extra(buffer, "request", hop, "slow");
    extra(buffer, "response", hop, "slow");
  }
  expect(buffer.entries.at(-1)!.requestHeaders?.values.Hop).toBe("current");
  expect(buffer.entries.at(-1)!.responseHeaders?.values.Hop).toBe("current");
  expect((buffer as unknown as { chains: Map<string, unknown> }).chains.size).toBe(0);
});

it("retires correlation metadata when an evicted request eventually finishes", () => {
  const buffer = new NetworkBuffer();
  request(buffer, "slow");
  for (let index = 0; index < 500; index += 1) {
    const id = `other-${index}`;
    request(buffer, id);
    response(buffer, false, id);
    buffer.collect("Network.loadingFinished", { requestId: id });
  }
  response(buffer, false, "slow");
  buffer.collect("Network.loadingFinished", { requestId: "slow" });
  expect(buffer.entries.some((entry) => entry.requestId === "slow")).toBe(false);
  expect((buffer as unknown as { chains: Map<string, unknown> }).chains.size).toBe(0);
});

it("does not retain credential-bearing invalid MIME values in metadata", () => {
  const buffer = new NetworkBuffer();
  request(buffer, "private", { request: {
    url: "http://fixture/post", method: "POST", hasPostData: true,
    headers: { "Content-Type": "text/plain Bearer secret-marker" },
  } });
  expect(JSON.stringify(buffer.entries)).not.toContain("secret-marker");
  expect(buffer.entries[0]!.capture?.contentType).toBe("");
});

it("waits for hop flags and accepts ExtraInfo before the base request", () => {
  const buffer = new NetworkBuffer();
  extra(buffer, "response", "network");
  extra(buffer, "request", "network");
  request(buffer);
  expect(buffer.entries[0]!.requestHeaders?.source).toBe("base");
  response(buffer);
  const entry = buffer.entries[0]!;
  expect(entry.requestHeaders).toMatchObject({ source: "extra-info",
    extraInfo: "available", values: { Hop: "network", Cookie: "[REDACTED]" } });
  expect(entry.responseHeaders?.statusCode).toBe(304);
  expect(entry.status).toBe(200);
  expect(networkSummary(entry)).not.toHaveProperty("capture");
  expect(JSON.stringify(networkSummary(entry))).not.toContain("Headers");
});

it("routes delayed redirect ExtraInfo across hops without overwriting the last hop", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  request(buffer, "r", { redirectHasExtraInfo: true,
    redirectResponse: { status: 302, headers: { Location: "/next" } } });
  response(buffer);
  extra(buffer, "request", "first");
  extra(buffer, "response", "first");
  expect(buffer.entries[1]!.requestHeaders?.values.Hop).toBeUndefined();
  extra(buffer, "response", "second");
  extra(buffer, "request", "second");
  expect(buffer.entries.map((entry) => entry.requestHeaders?.values.Hop))
    .toEqual(["first", "second"]);
  expect(buffer.entries.map((entry) => entry.responseHeaders?.values.Hop))
    .toEqual(["first", "second"]);
});

it("skips redirects without ExtraInfo even when later extras arrive first", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  extra(buffer, "request", "second");
  extra(buffer, "response", "second");
  request(buffer, "r", { redirectHasExtraInfo: false,
    redirectResponse: { status: 307 } });
  request(buffer, "r", { redirectHasExtraInfo: true,
    redirectResponse: { status: 302 } });
  response(buffer, false);
  expect(buffer.entries[0]!.requestHeaders?.extraInfo).toBe("unavailable");
  expect(buffer.entries[1]!.requestHeaders?.values.Hop).toBe("second");
  expect(buffer.entries[2]!.requestHeaders?.extraInfo).toBe("unavailable");
});

it("keeps the current hop on base headers when an earlier extra is missing", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  request(buffer, "r", { redirectHasExtraInfo: true,
    redirectResponse: { status: 302 } });
  response(buffer);
  extra(buffer, "request", "only observed request");
  extra(buffer, "response", "only observed response");
  expect(buffer.entries[1]!.requestHeaders?.source).toBe("base");
  expect(buffer.entries[1]!.responseHeaders?.source).toBe("base");
});

it("uses response ExtraInfo for failed requests without responseReceived", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  extra(buffer, "request", "cors");
  buffer.collect("Network.loadingFailed", { requestId: "r", errorText: "CORS" });
  extra(buffer, "response", "cors");
  expect(buffer.entries[0]!.responseHeaders).toMatchObject({
    source: "extra-info", statusCode: 304,
  });
  expect(buffer.entries[0]!.state).toBe("failed");
});

it("does not carry headers into a reused request ID without redirect evidence", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  response(buffer);
  extra(buffer, "request", "old");
  extra(buffer, "response", "old");
  buffer.collect("Network.loadingFinished", { requestId: "r" });
  const token = buffer.entries[0]!.capture;
  request(buffer);
  response(buffer);
  extra(buffer, "request", "ambiguous");
  extra(buffer, "response", "ambiguous");
  expect(buffer.entries[1]!.capture).not.toBe(token);
  expect(buffer.entries[1]!.requestHeaders).toMatchObject({
    source: "base", extraInfo: "unavailable",
  });
  expect(buffer.entries[1]!.requestHeaders?.values.Hop).toBeUndefined();
});

it("clears queued headers and refuses late extras for the cleared request", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  extra(buffer, "request", "old");
  buffer.read(() => true, 100, true, networkSummary);
  request(buffer);
  response(buffer);
  extra(buffer, "response", "old");
  expect(buffer.entries[0]!.requestHeaders?.extraInfo).toBe("unavailable");
  expect(buffer.entries[0]!.responseHeaders?.values.Hop).toBeUndefined();
  extra(buffer, "request", "uncertain before base", "fresh");
  request(buffer, "fresh");
  response(buffer, true, "fresh");
  expect(buffer.entries[1]!.requestHeaders?.values.Hop).toBeUndefined();
});

it("isolates root and associated session requests with identical request IDs", () => {
  const buffer = new NetworkBuffer();
  const child: ChildSource = { sessionId: "worker", targetId: "target",
    targetType: "worker", parentSessionId: null };
  request(buffer);
  request(buffer, "r", {}, child);
  response(buffer);
  response(buffer, true, "r", child);
  extra(buffer, "request", "root");
  extra(buffer, "response", "root");
  extra(buffer, "request", "worker", "r", child);
  extra(buffer, "response", "worker", "r", child);
  expect(buffer.entries.map((entry) => entry.requestHeaders?.values.Hop))
    .toEqual(["root", "worker"]);
});

it("invalidates a malformed extra slot instead of shifting the next hop into it", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  expect(() => buffer.collect("Network.requestWillBeSentExtraInfo", {
    requestId: "r", headers: { Header: 42 },
  })).toThrow();
  request(buffer, "r", { redirectHasExtraInfo: true,
    redirectResponse: { status: 302 } });
  response(buffer);
  extra(buffer, "request", "next");
  extra(buffer, "response", "next");
  expect(buffer.entries[1]!.requestHeaders?.extraInfo).toBe("unavailable");
});

it("bounds orphan queues and falls back without leaking their retained values", () => {
  const buffer = new NetworkBuffer();
  for (let index = 0; index < 501; index += 1) {
    extra(buffer, "request", `orphan-${index}`, `id-${index}`);
  }
  request(buffer);
  response(buffer);
  extra(buffer, "request", "later");
  expect(buffer.entries[0]!.requestHeaders?.extraInfo).toBe("unavailable");
  expect(buffer.entries[0]!.requestHeaders?.values.Hop).toBeUndefined();
  expect((buffer as unknown as { chains: Map<string, unknown> }).chains.size).toBe(0);
});

it("preserves duplicate-header separators and bounds metadata plus redacted headers", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  response(buffer);
  extra(buffer, "response", "", "r", undefined, {
    "X-Duplicate": "first\nsecond", "Set-Cookie": "a=secret\nb=secret",
    ...Object.fromEntries(Array.from({ length: 100 }, (_, index) =>
      [`X-${index}`, "x".repeat(1500)])),
  });
  const headers = buffer.entries[0]!.responseHeaders!;
  expect(headers.values["X-Duplicate"]).toBe("first\nsecond");
  expect(headers.values["Set-Cookie"]).toBe("[REDACTED]");
  expect(headers.omitted).toBeGreaterThan(0);
  expect(JSON.stringify(headers).length).toBeLessThanOrEqual(4096);
});

it("retains matched headers when later base response events arrive", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  response(buffer);
  extra(buffer, "response", "actual");
  response(buffer);
  expect(buffer.entries[0]!.responseHeaders?.values.Hop).toBe("actual");
});

it("retires completed IDs during clear before their correlation chain is reused", () => {
  const buffer = new NetworkBuffer();
  request(buffer);
  response(buffer);
  extra(buffer, "request", "completed");
  extra(buffer, "response", "completed");
  buffer.collect("Network.loadingFinished", { requestId: "r" });
  buffer.read(() => true, 100, true, networkSummary);
  request(buffer);
  response(buffer);
  extra(buffer, "request", "late completed");
  extra(buffer, "response", "late completed");
  expect(buffer.entries[0]!.requestHeaders?.extraInfo).toBe("unavailable");
  expect(buffer.entries[0]!.responseHeaders?.values.Hop).toBeUndefined();
});

it("releases completed correlation indexes during sustained traffic", () => {
  const buffer = new NetworkBuffer();
  for (let index = 0; index < 1501; index += 1) {
    const id = `sustained-${index}`;
    request(buffer, id);
    response(buffer, true, id);
    extra(buffer, "request", id, id);
    extra(buffer, "response", id, id);
    buffer.collect("Network.loadingFinished", { requestId: id });
  }
  expect(buffer.entries).toHaveLength(500);
  expect(buffer.dropped).toBe(1001);
  expect(buffer.entries.at(-1)!.requestHeaders?.values.Hop).toBe("sustained-1500");
  expect((buffer as unknown as { chains: Map<string, unknown> }).chains.size).toBe(0);
});

it("degrades only ExtraInfo after cumulative clear retirement exceeds its budget", () => {
  const buffer = new NetworkBuffer();
  for (let index = 0; index < 501; index += 1) {
    request(buffer, `retired-${index}`);
    response(buffer, false, `retired-${index}`);
    buffer.collect("Network.loadingFinished", { requestId: `retired-${index}` });
    buffer.read(() => true, 100, true, networkSummary);
  }
  request(buffer, "after-limit");
  response(buffer, true, "after-limit");
  extra(buffer, "request", "network", "after-limit");
  expect(buffer.entries[0]!.requestHeaders).toMatchObject({
    source: "base", extraInfo: "unavailable", values: { Base: "request" },
  });
  expect(buffer.entries[0]!.capture?.contentType).toBe("application/json");
});
