import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";
import { formatNetworkBodies } from "../src/observation/request-body-output.js";

let mock: ReturnType<typeof createChromeMock>;
let handlers: typeof import("../src/tools/index.js").TOOL_HANDLERS;
let rawBody: object;

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  rawBody = { postData: "/wAB", base64Encoded: true };
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Network.getRequestPostData") return rawBody;
    if (method === "Network.getResponseBody") {
      return { body: "response", base64Encoded: false };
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

function request(contentType: string, headers: Record<string, string> = {}) {
  emit("Network.requestWillBeSent", { requestId: "r", request: {
    method: "POST", url: "https://fixture/body", hasPostData: true,
    headers: { ...headers, "Content-Type": contentType },
    postData: "DO_NOT_CACHE_POST_DATA",
  } });
  emit("Network.responseReceived", { requestId: "r", hasExtraInfo: false,
    response: { status: 200, mimeType: "text/plain" } });
  emit("Network.loadingFinished", { requestId: "r" });
}

const read = (requestBodyFormat: string, extra: object = {}) =>
  call("read_network_request", { tabId: 1, requestId: "r", includeBody: false,
    includeRequestBody: true, requestBodyFormat, ...extra });

it("rejects fixed metadata that cannot fit instead of exceeding the output cap", () => {
  const value = "\u0001".repeat(1024);
  const details = { request: { requestId: value, method: value, url: value,
    type: value, errorText: value, source: { sessionId: value,
      targetId: value, parentSessionId: value, targetType: "worker" } },
  requestHeaders: { values: { extra: "\u0002".repeat(1024) } } };
  expect(() => formatNetworkBodies(details, undefined, undefined))
    .toThrow("metadata exceeds the output limit");
});

function multipart(parts: { name: string; value: string; filename?: string }[]) {
  const quoted = (value: string) => '"' + value.replace(/["\\]/g, "\\$&") + '"';
  return parts.map((part) => "--test\r\nContent-Disposition: form-data; name=" +
    quoted(part.name) + (part.filename === undefined ? ""
      : "; filename=" + quoted(part.filename)) + "\r\n\r\n" + part.value + "\r\n")
    .join("") + "--test--\r\n";
}

it("requires explicit formats and preserves default output", async () => {
  request("application/octet-stream");
  const normal = await call("read_network_request", { tabId: 1, requestId: "r" });
  expect(normal).not.toHaveProperty("requestBody");
  await expect(call("read_network_request", { tabId: 1, requestId: "r",
    includeBody: false, includeRequestBody: true })).rejects.toThrow(/unsupported/);
  mock.debugger.sendCommand.mockClear();
  await expect(call("read_network_request", { tabId: 1, requestId: "r",
    requestBodyFormat: "base64" })).rejects.toThrow(/includeRequestBody/);
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
});

it("returns binary bytes exactly with explicit unknown completeness", async () => {
  request("application/octet-stream");
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  rawBody = { postData: bytes.toString("base64"), base64Encoded: true };
  const result = await read("base64");
  expect(Buffer.from(result.requestBody.data, "base64")).toEqual(bytes);
  expect(result.requestBody).toMatchObject({ state: "available", format: "base64",
    byteLength: 256, returnedBytes: 256, redacted: false, truncated: false,
    completeness: "unknown", encodingSource: "base64" });
});

it.each(["text/plain", "application/json", "application/x-www-form-urlencoded",
  "application/problem+json", "multipart/form-data; boundary=test", ""])(
  "refuses binary mode for %s before querying the body", async (mime) => {
    request(mime);
    mock.debugger.sendCommand.mockClear();
    await expect(read("base64")).rejects.toThrow(/unsupported/);
    expect(mock.debugger.sendCommand.mock.calls.some((args) =>
      args[1] === "Network.getRequestPostData")).toBe(false);
  },
);

it("uses retained bounded multipart metadata when the public header group is full", async () => {
  const headers = Object.fromEntries(Array.from({ length: 64 }, (_, i) =>
    [`X-${i}`, "ordinary"]));
  request('multipart/form-data; boundary="test"', headers);
  rawBody = { postData: multipart([{ name: "title", value: "中文" },
    { name: "title", value: "second" }, { name: "token", value: "PRIVATE_TOKEN" },
    { name: "file", filename: "file.bin", value: "FILE_BYTES_NEVER_OUTPUT" }]),
  base64Encoded: false };
  const result = await read("multipart");
  expect(result.requestHeaders.values).not.toHaveProperty("Content-Type");
  expect(result.requestBody).toMatchObject({ format: "multipart", partial: true,
    filesOmitted: true, redacted: true, omittedParts: 0 });
  expect(result.requestBody.parts.slice(0, 2).map((p: { value: string }) => p.value))
    .toEqual(["中文", "second"]);
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_TOKEN|FILE_BYTES_NEVER_OUTPUT/);
});

it("keeps both bodies and escaped multipart metadata inside the total budget", async () => {
  request("multipart/form-data; boundary=test");
  const parts = Array.from({ length: 128 }, (_, i) => ({
    name: `${i}-` + "x".repeat(990), value: "\u0001".repeat(100),
    ...(i > 100 ? { filename: "f".repeat(1000) } : {}),
  }));
  rawBody = { postData: multipart(parts), base64Encoded: false };
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Network.getRequestPostData" ? rawBody
      : { body: "\u0002".repeat(50_000), base64Encoded: false });
  const result = await read("multipart", { maxChars: 50_000, includeBody: true });
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(50_000);
  expect(result.requestBody.omittedParts).toBeGreaterThan(0);
  expect(result.requestBody.omittedParts + result.requestBody.parts.length).toBe(128);
  expect(result.requestBody.filesOmitted).toBe(true);
  expect(result.requestBody.truncated).toBe(true);
  expect(result.body.truncated).toBe(true);
});

it("keeps binary output valid when the shared JSON budget forces further truncation", async () => {
  request("application/protobuf");
  rawBody = { postData: Buffer.alloc(60_000, 255).toString("base64"),
    base64Encoded: true };
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Network.getRequestPostData" ? rawBody
      : { body: "\u0002".repeat(50_000), base64Encoded: false });
  const result = await read("base64", { maxChars: 50_000, includeBody: true });
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(50_000);
  const bytes = Buffer.from(result.requestBody.data, "base64");
  expect(bytes.toString("base64")).toBe(result.requestBody.data);
  expect(bytes.length).toBe(result.requestBody.returnedBytes);
  expect(result.requestBody.byteLength).toBe(60_000);
  expect(result.requestBody.truncated).toBe(true);
});

it.each(["base64", "multipart"])("rejects an in-flight %s result after clear", async (format) => {
  request(format === "base64" ? "application/octet-stream"
    : "multipart/form-data; boundary=test");
  let finish!: (value: object) => void;
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Network.getRequestPostData"
      ? await new Promise((resolve) => { finish = resolve; }) : {});
  const pending = read(format);
  const rejected = expect(pending).rejects.toThrow(/expired|ended/);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await call("read_network_requests", { tabId: 1, clear: true });
  finish(format === "base64" ? { postData: "/w==", base64Encoded: true }
    : { postData: multipart([{ name: "name", value: "value" }]) });
  await rejected;
});

it("does not retain raw credentials in multipart Content-Type metadata", async () => {
  request('multipart/form-data; boundary="Bearer FAKE_CREDENTIAL"');
  const { observationCollector } = await import("../src/observation/collector.js");
  const state = await observationCollector.observe(1, "network");
  expect(JSON.stringify(state.network.entries)).not.toContain("FAKE_CREDENTIAL");
  expect((await call("read_network_requests", { tabId: 1 })).entries[0])
    .not.toHaveProperty("capture");
});
