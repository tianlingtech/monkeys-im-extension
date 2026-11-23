import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let handlers: typeof import("../src/tools/index.js").TOOL_HANDLERS;

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
    if (method === "Network.getRequestPostData") {
      return { postData: '{"id":9007199254740993,"password":"fake-secret"}' };
    }
    if (method === "Network.getResponseBody") {
      return { body: "response text", base64Encoded: false };
    }
    return {};
  });
  handlers = (await import("../src/tools/index.js")).TOOL_HANDLERS;
  await call("read_network_requests", { tabId: 1 });
});

async function call(name: string, args: object) {
  const result = await handlers.get(name as never)!(args, {});
  return JSON.parse(result.content as string);
}

function emit(method: string, params: object) {
  mock.debugger.onEvent.emit({ tabId: 1 }, method, params);
}

function request(mime = "application/json", hasPostData: boolean | undefined = true) {
  emit("Network.requestWillBeSent", { requestId: "r", request: {
    method: "POST", url: "https://fixture/request", hasPostData,
    headers: { "Content-Type": mime }, postData: "NEVER_RETAIN_RAW_POST",
  } });
  emit("Network.responseReceived", { requestId: "r", hasExtraInfo: false,
    response: { status: 200, mimeType: "text/plain" } });
  emit("Network.loadingFinished", { requestId: "r" });
}

async function read(extra: object = {}) {
  return await call("read_network_request", { tabId: 1, requestId: "r",
    includeBody: false, includeRequestBody: true, ...extra });
}

function requestWithoutMetadata(method: string) {
  emit("Network.requestWillBeSent", { requestId: "r", request: {
    method, url: "https://fixture/request", headers: {},
  } });
  emit("Network.responseReceived", { requestId: "r", hasExtraInfo: false,
    response: { status: 200, mimeType: "text/plain" } });
  emit("Network.loadingFinished", { requestId: "r" });
}

it.each(["GET", "HEAD", "POST"])(
  "preserves response and metadata when %s has no native post data signal",
  async (method) => {
    requestWithoutMetadata(method);
    mock.debugger.sendCommand.mockImplementation(async (_source, command) => {
      if (command === "Network.getRequestPostData") {
        throw new Error("No post data available for the request PRIVATE");
      }
      return { body: "response text", base64Encoded: false };
    });
    const result = await read({ includeBody: true, includeHeaders: false });
    expect(result.request).toMatchObject({ method, status: 200 });
    expect(result.body.state).toBe("available");
    expect(result.requestBody).toMatchObject({ state: "unavailable", reason: "expired",
      message: expect.stringContaining("may have no body") });
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    expect(result.requestBody).not.toHaveProperty("text");
  },
);

it("does not mistake an empty request body for an absent body", async () => {
  request("text/plain", true);
  mock.debugger.sendCommand.mockResolvedValueOnce({ postData: "" });
  expect((await read()).requestBody).toMatchObject({ state: "available", text: "" });
});

it("still rejects actual post data without MIME metadata", async () => {
  requestWithoutMetadata("POST");
  await expect(read()).rejects.toThrow(/MIME type is unsupported/);
});

it.each(["base64", "multipart"])(
  "does not probe missing MIME metadata for explicit %s format", async (format) => {
    requestWithoutMetadata("GET");
    await expect(read({ requestBodyFormat: format })).rejects.toThrow(/MIME/);
    expect(mock.debugger.sendCommand.mock.calls.map((args) => args[1]))
      .not.toContain("Network.getRequestPostData");
  },
);

it("does not hide unknown CDP failures while probing missing body metadata", async () => {
  requestWithoutMetadata("GET");
  mock.debugger.sendCommand.mockRejectedValueOnce(new Error("PRIVATE CDP failure"));
  await expect(read()).rejects.toThrow("Request body CDP read failed (unknown).");
});

it("rejects an unavailable no-post-data result after observation clear", async () => {
  requestWithoutMetadata("GET");
  let fail!: (error: Error) => void;
  mock.debugger.sendCommand.mockImplementation(async (_source, method) =>
    method === "Network.getRequestPostData"
      ? await new Promise((_resolve, reject) => { fail = reject; }) : {});
  const pending = read();
  const rejected = expect(pending).rejects.toThrow(/expired|ended/);
  await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
  await call("read_network_requests", { tabId: 1, clear: true });
  fail(new Error("No post data available for the request"));
  await rejected;
});

it("reads request bodies only by explicit opt-in without changing default output", async () => {
  request();
  const normal = await call("read_network_request", { tabId: 1, requestId: "r" });
  expect(normal).not.toHaveProperty("requestBody");
  expect(mock.debugger.sendCommand.mock.calls.map((args) => args[1]))
    .not.toContain("Network.getRequestPostData");
  const result = await read();
  expect(result.requestBody).toMatchObject({ state: "available",
    source: "Network.getRequestPostData", redacted: true, truncated: false });
  expect(result.requestBody.text).toContain('"id":9007199254740993');
  expect(result.requestBody.text).not.toContain("fake-secret");
  expect(result.requestBody.text).toContain("[REDACTED]");
});

it("redacts decoded form credentials and preserves unrelated original encodings", async () => {
  request("application/x-www-form-urlencoded; charset=UTF-8");
  mock.debugger.sendCommand.mockResolvedValueOnce({ postData:
    "plain=a+b&%74oken=private&api%5Fkey=private2&n=01&plain=%41&v=Bearer%20private3" });
  const result = await read();
  expect(result.requestBody.text).toBe("plain=a+b&%74oken=%5BREDACTED%5D&"
    + "api%5Fkey=%5BREDACTED%5D&n=01&plain=%41&v=Bearer%20%5BREDACTED%5D");
});

it.each(["multipart/form-data; boundary=x", "application/octet-stream", ""])(
  "rejects unsupported request body type %s without reading partial or binary data",
  async (mime) => {
    request(mime);
    await expect(read()).rejects.toThrow(/MIME type is unsupported/);
    expect(mock.debugger.sendCommand.mock.calls.map((args) => args[1]))
      .not.toContain("Network.getRequestPostData");
  },
);

it("returns absent only for a native hasPostData=false signal", async () => {
  request("", false);
  expect((await read()).requestBody).toEqual({ state: "absent" });
  expect(mock.debugger.sendCommand.mock.calls.map((args) => args[1]))
    .not.toContain("Network.getRequestPostData");
  request();
  mock.debugger.sendCommand.mockRejectedValueOnce(new Error("private browser error"));
  await expect(read()).rejects.toThrow("Request body CDP read failed (unknown).");
});

it("supports legacy strings and new base64 postData while rejecting invalid UTF-8", async () => {
  request("text/plain");
  mock.debugger.sendCommand.mockResolvedValueOnce({
    postData: Buffer.from("中文 request").toString("base64"), base64Encoded: true,
  });
  expect((await read()).requestBody.text).toBe("中文 request");
  mock.debugger.sendCommand.mockResolvedValueOnce({ postData: "/w==", base64Encoded: true });
  await expect(read()).rejects.toThrow(/not valid UTF-8/);
});

it("rejects malformed results, oversized raw post data, and malformed form encoding", async () => {
  request();
  mock.debugger.sendCommand.mockResolvedValueOnce({ postData: 42 });
  await expect(read()).rejects.toThrow(/invalid request post data/);
  mock.debugger.sendCommand.mockResolvedValueOnce({ postData: "x".repeat(1024 * 1024 + 1) });
  expect((await read()).requestBody).toMatchObject({
    state: "unavailable", reason: "too_large",
    message: expect.stringContaining("includeRequestBody=false"),
  });
  request("application/x-www-form-urlencoded");
  mock.debugger.sendCommand.mockResolvedValueOnce({ postData: "token=%FF" });
  await expect(read()).rejects.toThrow(/invalid form encoding/);
});

it("shares the serialized output budget between both escaped bodies", async () => {
  request("text/plain");
  mock.debugger.sendCommand.mockImplementation(async (_source, method) =>
    method === "Network.getRequestPostData" ? { postData: "\u0001".repeat(60_000) }
      : { body: "\u0002".repeat(60_000), base64Encoded: false });
  const result = await read({ maxChars: 50_000, includeBody: true });
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(50_000);
  expect(result.requestBody.truncated).toBe(true);
  expect(result.body.truncated).toBe(true);
  expect(result.requestBody.text.length).toBeGreaterThan(1000);
  expect(result.body.text.length).toBeGreaterThan(1000);
});

it.each(["clear", "redirect", "detach", "close"])(
  "rejects an in-flight post data result after %s",
  async (action) => {
    request();
    let finish!: (value: object) => void;
    mock.debugger.sendCommand.mockImplementation(async (_source, method) =>
      method === "Network.getRequestPostData"
        ? await new Promise((resolve) => { finish = resolve; }) : {});
    const pending = read();
    const rejected = expect(pending).rejects.toThrow(/expired|ended/);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    if (action === "clear") {
      await call("read_network_requests", { tabId: 1, clear: true });
    }
    if (action === "redirect") request();
    if (action === "detach") await mock.debugger.detach({ tabId: 1 });
    if (action === "close") {
      mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
    }
    finish({ postData: "old" });
    await rejected;
  },
);

it("does not reject a current body when only matching ExtraInfo arrives meanwhile", async () => {
  request();
  emit("Network.requestWillBeSent", { requestId: "fresh", request: {
    method: "POST", url: "https://fixture/fresh", hasPostData: true,
    headers: { "Content-Type": "application/json" },
  } });
  emit("Network.responseReceived", { requestId: "fresh", hasExtraInfo: true,
    response: { status: 200, mimeType: "text/plain" } });
  emit("Network.loadingFinished", { requestId: "fresh" });
  let finish!: (value: object) => void;
  mock.debugger.sendCommand.mockImplementation(async (_source, method) =>
    method === "Network.getRequestPostData"
      ? await new Promise((resolve) => { finish = resolve; }) : {});
  const pending = call("read_network_request", { tabId: 1, requestId: "fresh",
    includeBody: false, includeRequestBody: true });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  emit("Network.requestWillBeSentExtraInfo", {
    requestId: "fresh", headers: { Actual: "request" },
  });
  emit("Network.responseReceivedExtraInfo", {
    requestId: "fresh", headers: { Actual: "response" }, statusCode: 200,
  });
  finish({ postData: "{}" });
  const result = await pending;
  expect(result.requestHeaders.source).toBe("extra-info");
  expect(result.responseHeaders.source).toBe("extra-info");
});

it("keeps bodies and ExtraInfo out of both live summaries and persisted history", async () => {
  await call("observation_history", { action: "configure", enabled: true });
  request();
  await read();
  emit("Network.requestWillBeSentExtraInfo", { requestId: "r",
    headers: { Authorization: "NEVER_RETAIN_RAW_EXTRA" } });
  const live = await call("read_network_requests", { tabId: 1 });
  const saved = await call("observation_history", { action: "read" });
  expect(saved.records).toHaveLength(3);
  const serialized = JSON.stringify({ live, saved,
    store: await mock.storage.local.get("mie.observationHistory.v1") });
  for (const forbidden of ["postData", "requestBody", "capture", "requestHeaders",
    "responseHeaders", "NEVER_RETAIN_RAW", "fake-secret"]) {
    if (forbidden === "capture") {
      expect(live.entries[0]).not.toHaveProperty("capture");
    } else expect(serialized).not.toContain(forbidden);
  }
});

it("routes post data to the selected child session and rejects results after detach", async () => {
  request("text/plain");
  emit("Target.attachedToTarget", { sessionId: "worker", waitingForDebugger: false,
    targetInfo: { type: "worker", targetId: "worker", url: "https://fixture/w.js" } });
  await call("read_network_requests", { tabId: 1, includeSubSessions: true });
  const child = { tabId: 1, sessionId: "worker" };
  mock.debugger.onEvent.emit(child, "Network.requestWillBeSent", {
    requestId: "r", request: { method: "POST", url: "https://fixture/child",
      headers: { "Content-Type": "text/plain" }, hasPostData: true },
  });
  mock.debugger.sendCommand.mockImplementation(async (source, method) =>
    method === "Network.getRequestPostData"
      ? { postData: (source as { sessionId?: string }).sessionId ?? "root" } : {});
  expect((await read()).requestBody.text).toBe("root");
  expect((await read({ sessionId: "worker" })).requestBody.text).toBe("worker");
  let finish!: (value: object) => void;
  mock.debugger.sendCommand.mockImplementation(async (_source, method) =>
    method === "Network.getRequestPostData"
      ? await new Promise((resolve) => { finish = resolve; }) : {});
  const pending = read({ sessionId: "worker" });
  const rejected = expect(pending).rejects.toThrow(/unavailable|expired/);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  emit("Target.detachedFromTarget", { sessionId: "worker", targetId: "worker" });
  finish({ postData: "detached child data" });
  await rejected;
});

it("omits header maps and scope when includeHeaders is false", async () => {
  request();
  const full = await read();
  const slim = await read({ includeHeaders: false });
  expect(Object.keys(full)).toEqual(expect.arrayContaining(
    ["requestHeaders", "responseHeaders", "scope"]));
  expect(Object.keys(slim).sort()).toEqual(["body", "request", "requestBody"]);
  expect(slim.requestBody).toEqual(full.requestBody);
});

it.each(["response", "request", "both"])(
  "retains independent results when %s bodies are evicted", async (side) => {
    request();
    mock.debugger.sendCommand.mockImplementation(async (_source, method) => {
      if (method === "Network.getResponseBody") {
        if (side !== "request") throw new Error("No resource with given identifier found");
        return { body: "response", base64Encoded: false };
      }
      if (method === "Network.getRequestPostData") {
        if (side !== "response") throw new Error("No post data available for the request");
        return { postData: '{"token":"PRIVATE","ok":true}' };
      }
      return {};
    });
    const result = await read({ includeBody: true });
    expect(result.request.status).toBe(200);
    expect(result.body.state).toBe(side === "request" ? "available" : "unavailable");
    expect(result.requestBody.state).toBe(side === "response"
      ? "available" : "unavailable");
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(50000);
  },
);

it("reads a small request body despite an oversized response", async () => {
  request();
  mock.debugger.sendCommand.mockImplementation(async (_source, method) =>
    method === "Network.getResponseBody"
      ? { body: "x".repeat(1024 * 1024 + 1), base64Encoded: false }
      : { postData: '{"probe":true}' });
  const result = await read({ includeBody: true, maxChars: 1000 });
  expect(result.body.reason).toBe("too_large");
  expect(result.requestBody.text).toBe('{"probe":true}');
});

it.each(["Network.getResponseBody", "Network.getRequestPostData"])(
  "rejects stale metadata even if %s returns a recoverable error", async (method) => {
    request();
    let fail!: (reason: Error) => void;
    mock.debugger.sendCommand.mockImplementation(async (_source, currentMethod) => {
      if (currentMethod === method) {
        return await new Promise((_resolve, reject) => { fail = reject; });
      }
      return { body: "response", base64Encoded: false };
    });
    const pending = read({ includeBody: true });
    const rejected = expect(pending).rejects.toThrow(/expired|ended/);
    await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
    await call("read_network_requests", { tabId: 1, clear: true });
    fail(new Error("No resource with given identifier found"));
    await rejected;
  },
);
