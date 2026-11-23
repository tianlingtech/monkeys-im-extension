import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

let chromeMock: ReturnType<typeof createChromeMock>;
let tools: typeof import("../src/tools/index.js");

beforeEach(async () => {
  vi.resetModules();
  chromeMock = createChromeMock();
  chromeMock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Network.getResponseBody"
      ? { body: '{"ok":false,"token":"fake-body-secret","data":42}',
        base64Encoded: false }
      : {});
  vi.stubGlobal("chrome", chromeMock);
  tools = await import("../src/tools/index.js");
  await call("read_network_requests", { tabId: 1 });
});

async function call(name: string, args: Record<string, unknown>) {
  const handler = tools.TOOL_HANDLERS.get(name as never);
  expect(handler).toBeTypeOf("function");
  const result = await handler!(args, {});
  return JSON.parse(String(result.content));
}

function emit(method: string, params: object, tabId = 1) {
  chromeMock.debugger.onEvent.emit({ tabId }, method, params);
}

function request(id = "r", mimeType = "application/json", finished = true) {
  emit("Network.requestWillBeSent", {
    requestId: id, request: { url: "http://fixture/api", method: "GET",
      headers: { Authorization: "fake-header-secret", Accept: "application/json" } },
  });
  emit("Network.responseReceived", { requestId: id, response: {
    status: 200, mimeType, headers: { "Set-Cookie": "fake-cookie-secret", ETag: "v1" },
  } });
  if (finished) emit("Network.loadingFinished", { requestId: id });
}

it("does not expose redirect query credentials in list or detail results", async () => {
  emit("Network.requestWillBeSent", { requestId: "safe", request: {
    method: "GET", url: "https://fixture/?q=audio&_vercel_jwt=PRIVATE_QUERY",
  } });
  emit("Network.responseReceived", { requestId: "safe", response: {
    status: 302, mimeType: "text/plain", headers: {
      Location: "/next?_vercel_jwe=PRIVATE_LOCATION&q=audio",
    },
  } });
  const list = await call("read_network_requests", { tabId: 1 });
  const detail = await call("read_network_request", {
    tabId: 1, requestId: "safe", includeBody: false,
  });
  expect(list.entries[0].url).toContain("q=audio&_vercel_jwt=[REDACTED]");
  expect(detail.responseHeaders.values.Location)
    .toBe("/next?_vercel_jwe=[REDACTED]&q=audio");
  expect(JSON.stringify({ list, detail })).not.toContain("PRIVATE");
});

it("reads a response on demand and redacts stored headers and JSON keys", async () => {
  request();
  const list = await call("read_network_requests", { tabId: 1 });
  expect(list.entries[0]).not.toHaveProperty("requestHeaders");
  const detail = await call("read_network_request", { tabId: 1, requestId: "r" });
  expect(detail.request.status).toBe(200);
  expect(detail.requestHeaders.values.Authorization).toBe("[REDACTED]");
  expect(detail.responseHeaders.values.ETag).toBe("v1");
  expect(JSON.parse(detail.body.text)).toEqual({
    ok: false, token: "[REDACTED]", data: 42,
  });
  expect(JSON.stringify(detail)).not.toContain("fake-");
  expect(detail.body.redacted).toBe(true);
});

it.each(["pending", "failed"])(
  "preserves %s metadata with includeBody=false and explains body errors",
  async (state) => {
    request("r", "application/json", false);
    if (state === "failed") emit("Network.loadingFailed", {
      requestId: "r", errorText: "net::ERR_FAILED",
    });
    for (const bodyArgs of [{}, { includeBody: true }]) {
      const result = await call("read_network_request", {
        tabId: 1, requestId: "r", includeHeaders: false, ...bodyArgs,
      });
      expect(result.request.state).toBe(state);
      expect(result.body).toMatchObject({ state: "unavailable",
        reason: "not_finished", message: expect.stringContaining("includeBody=false") });
    }
    const detail = await call("read_network_request", {
      tabId: 1, requestId: "r", includeBody: false, includeHeaders: false,
    });
    expect(detail.request.state).toBe(state);
    expect(detail.body.state).toBe("omitted");
    expect(chromeMock.debugger.sendCommand.mock.calls.some(
      ([, method]) => method === "Network.getResponseBody")).toBe(false);
  },
);

it("suggests metadata-only reading when Chrome evicts a finished body", async () => {
  request();
  chromeMock.debugger.sendCommand.mockRejectedValue(new Error("No resource"));
  expect((await call("read_network_request", { tabId: 1, requestId: "r" }))
    .body).toMatchObject({ state: "unavailable", reason: "expired",
      message: expect.stringMatching(/unavailable or expired.*includeBody=false/) });
});

it("rejects cleared and cross-tab bodies even when Chrome retains them", async () => {
  request();
  await expect(call("read_network_request", { tabId: 2, requestId: "r" }))
    .rejects.toThrow(/not found|expired/i);
  await call("read_network_requests", { tabId: 1, clear: true });
  await expect(call("read_network_request", { tabId: 1, requestId: "r" }))
    .rejects.toThrow(/not found|expired/i);
  expect(chromeMock.debugger.sendCommand.mock.calls
    .filter((args) => args[1] === "Network.getResponseBody")).toHaveLength(0);
});

it("supports headers-only reads for unfinished and binary requests", async () => {
  request("pending", "application/json", false);
  expect((await call("read_network_request", {
    tabId: 1, requestId: "pending", includeBody: false,
  })).body.state).toBe("omitted");
  expect((await call("read_network_request", { tabId: 1, requestId: "pending" }))
    .body.reason).toBe("not_finished");
  request("binary", "image/png");
  await expect(call("read_network_request", { tabId: 1, requestId: "binary" }))
    .rejects.toThrow(/not supported/i);
});

it("redacts prefixed keys while retaining ordinary header values", async () => {
  request();
  emit("Network.responseReceived", { requestId: "r", response: {
    status: 200, mimeType: "text/plain", headers: {
      "X-Key": "fake-key", "X-Auth-Key": "fake-auth", "X-Fixture": "plain",
    },
  } });
  const detail = await call("read_network_request", {
    tabId: 1, requestId: "r", includeBody: false,
  });
  expect(detail.responseHeaders.values).toEqual({
    "X-Key": "[REDACTED]", "X-Auth-Key": "[REDACTED]", "X-Fixture": "plain",
  });
  expect(detail.responseHeaders.redacted).toBe(2);
});

it("masks bare x-atok values from base and ExtraInfo header events", async () => {
  emit("Network.requestWillBeSent", {
    requestId: "auth", request: { url: "https://fixture.test/api", method: "GET",
      headers: { "X-Atok": "fixture-auth-base", "X-Ordinary": "visible" } },
  });
  const args = { tabId: 1, requestId: "auth", includeBody: false };
  const base = await call("read_network_request", args);
  expect(base.requestHeaders.values).toEqual({
    "X-Atok": "[REDACTED]", "X-Ordinary": "visible",
  });

  emit("Network.responseReceived", { requestId: "auth", hasExtraInfo: true,
    response: { status: 200, mimeType: "text/plain" } });
  emit("Network.requestWillBeSentExtraInfo", {
    requestId: "auth", headers: { "x-atok": "fixture-auth-extra" },
  });
  emit("Network.responseReceivedExtraInfo", {
    requestId: "auth", headers: { "X-ATOK": "fixture-auth-response" },
    statusCode: 200,
  });
  const extra = await call("read_network_request", args);
  expect(extra.requestHeaders).toMatchObject({
    source: "extra-info", values: { "x-atok": "[REDACTED]" },
  });
  expect(extra.responseHeaders).toMatchObject({
    source: "extra-info", values: { "X-ATOK": "[REDACTED]" },
  });
  expect(JSON.stringify(extra)).not.toContain("fixture-auth-");
});

it("rejects a body result if clear happens while the CDP read is pending", async () => {
  request();
  let finish!: (result: object) => void;
  chromeMock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Network.getResponseBody") {
      return await new Promise((resolve) => { finish = resolve; });
    }
    return {};
  });
  const pending = call("read_network_request", { tabId: 1, requestId: "r" });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await call("read_network_requests", { tabId: 1, clear: true });
  const rejected = expect(pending).rejects.toThrow(/expired|ended/i);
  finish({ body: "old", base64Encoded: false });
  await rejected;
});

it("bounds escaped body output and header storage", async () => {
  request();
  emit("Network.responseReceived", { requestId: "r", response: {
    status: 200, mimeType: "text/plain",
    headers: Object.fromEntries(Array.from({ length: 90 }, (_, index) =>
      [`x-header-${index}`, "v".repeat(1500)])),
  } });
  chromeMock.debugger.sendCommand.mockResolvedValue({
    body: "\u0001".repeat(60_000), base64Encoded: false,
  });
  const detail = await call("read_network_request", {
    tabId: 1, requestId: "r", maxChars: 50_000,
  });
  expect(JSON.stringify(detail).length).toBeLessThanOrEqual(50_000);
  expect(JSON.stringify(detail.responseHeaders).length).toBeLessThanOrEqual(4096);
  expect(detail.responseHeaders.omitted).toBeGreaterThan(0);
  expect(detail.responseHeaders.truncated).toBe(true);
  expect(detail.body.truncated).toBe(true);
  expect(detail.body.text.length).toBeGreaterThan(5000);
});

it("redacts nested JSON values without changing numeric or escape spellings", async () => {
  request();
  const source = '{"id":9007199254740993,"value":1.234567890123456789,'
    + '"label":"\\u0041","tokens":[{"nested":[1,{"x":"y"}]}],'
    + '"child":{"password":"fake"},"text":"Bearer fake-token"}';
  chromeMock.debugger.sendCommand.mockResolvedValueOnce({
    body: source, base64Encoded: false,
  });
  const detail = await call("read_network_request", { tabId: 1, requestId: "r" });
  expect(detail.body.text).toContain('"id":9007199254740993');
  expect(detail.body.text).toContain('"value":1.234567890123456789');
  expect(detail.body.text).toContain('"label":"\\u0041"');
  expect(JSON.parse(detail.body.text)).toMatchObject({
    tokens: "[REDACTED]", child: { password: "[REDACTED]" },
    text: "Bearer [REDACTED]",
  });
});

it("decodes base64 text and reports a Chrome-evicted body explicitly", async () => {
  request();
  chromeMock.debugger.sendCommand.mockResolvedValueOnce({
    body: Buffer.from("中文 response").toString("base64"), base64Encoded: true,
  });
  expect((await call("read_network_request", { tabId: 1, requestId: "r" }))
    .body.text).toBe("中文 response");
  chromeMock.debugger.sendCommand.mockRejectedValueOnce(new Error("Evicted."));
  expect((await call("read_network_request", { tabId: 1, requestId: "r" }))
    .body.reason).toBe("expired");
  expect((await call("read_network_request", {
    tabId: 1, requestId: "r", includeBody: false,
  })).body.state).toBe("omitted");
});

it("uses the last redirect hop and returns empty no-content bodies", async () => {
  request();
  emit("Network.requestWillBeSent", {
    requestId: "r", request: { url: "http://fixture/final", method: "GET" },
    redirectResponse: { status: 302, headers: { Location: "/final" } },
  });
  emit("Network.responseReceived", {
    requestId: "r", response: { status: 204, mimeType: "" },
  });
  emit("Network.loadingFinished", { requestId: "r" });
  const detail = await call("read_network_request", { tabId: 1, requestId: "r" });
  expect(detail.request.url).toBe("http://fixture/final");
  expect(detail.request.status).toBe(204);
  expect(detail.body.text).toBe("");
  expect(chromeMock.debugger.sendCommand.mock.calls
    .filter((args) => args[1] === "Network.getResponseBody")).toHaveLength(0);
});

it.each(["detach", "close", "redirect", "evict"])(
  "rejects in-flight detail after %s",
  async (action) => {
    request();
    let finish!: (result: object) => void;
    chromeMock.debugger.sendCommand.mockImplementation(async (_target, method) => {
      if (method === "Network.getResponseBody") {
        return await new Promise((resolve) => { finish = resolve; });
      }
      return {};
    });
    const pending = call("read_network_request", { tabId: 1, requestId: "r" });
    const rejected = expect(pending).rejects.toThrow(/expired|ended/i);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    if (action === "detach") await chromeMock.debugger.detach({ tabId: 1 });
    if (action === "close") {
      chromeMock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
    }
    if (action === "redirect") request();
    if (action === "evict") {
      for (let index = 0; index < 500; index += 1) request(`new-${index}`);
    }
    finish({ body: "old", base64Encoded: false });
    await rejected;
  },
);

it("rejects excessive raw bodies and malformed encoded text", async () => {
  request();
  chromeMock.debugger.sendCommand.mockResolvedValueOnce({
    body: "x".repeat(1024 * 1024 + 1), base64Encoded: false,
  });
  expect((await call("read_network_request", { tabId: 1, requestId: "r" }))
    .body).toMatchObject({ state: "unavailable", reason: "too_large",
      message: expect.stringContaining("UTF-16 code units") });
  chromeMock.debugger.sendCommand.mockResolvedValueOnce({
    body: "/w==", base64Encoded: true,
  });
  await expect(call("read_network_request", { tabId: 1, requestId: "r" }))
    .rejects.toThrow(/not valid UTF-8/i);
});
