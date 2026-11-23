import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let handlers: typeof import("../src/tools/index.js").TOOL_HANDLERS;
let raw: unknown;

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  raw = formBody("final");
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Network.getRequestPostData" ? raw : {});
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

function start(headers: Record<string, string>, redirect = false) {
  emit("Network.requestWillBeSent", { requestId: "r", request: {
    method: "POST", url: `http://fixture/${redirect ? "final" : "start"}`,
    hasPostData: true, headers,
  }, ...(redirect ? { redirectHasExtraInfo: true,
    redirectResponse: { status: 307, headers: {} } } : {}) });
}

function finish() {
  emit("Network.responseReceived", { requestId: "r", hasExtraInfo: true,
    response: { status: 200, mimeType: "text/plain", headers: {} } });
  emit("Network.loadingFinished", { requestId: "r" });
}

function extra(headers: Record<string, string>) {
  emit("Network.requestWillBeSentExtraInfo", { requestId: "r", headers });
}

function extraResponse() {
  emit("Network.responseReceivedExtraInfo", { requestId: "r",
    statusCode: 200, headers: {} });
}

function formBody(boundary: string) {
  return { postData: `--${boundary}\r\nContent-Disposition: form-data; ` +
    'name="title"\r\n\r\nVISIBLE\r\n' + `--${boundary}--\r\n`,
  base64Encoded: false };
}

const read = (requestBodyFormat = "multipart") => call("read_network_request", {
  tabId: 1, requestId: "r", includeBody: false, includeRequestBody: true,
  requestBodyFormat,
});

it("reads the actual last hop after a 307 omits base Content-Type", async () => {
  start({ "Content-Type": "multipart/form-data; boundary=first" });
  extra({ "Content-Type": "multipart/form-data; boundary=first" });
  extraResponse();
  start({ Referer: "http://fixture/start" }, true);
  extra({ "Content-Type": "multipart/form-data; boundary=final" });
  extraResponse();
  finish();
  const result = await read();
  expect(result.request.url).toBe("http://fixture/final");
  expect(result.requestBody.parts[0]).toMatchObject({ name: "title", value: "VISIBLE" });
});

it("retains matched ExtraInfo metadata independently of the public header cap", async () => {
  start({ Referer: "http://fixture/start" });
  extra({ ...Object.fromEntries(Array.from({ length: 64 }, (_, i) =>
    [`X-${i}`, "value"])), "Content-Type": "multipart/form-data; boundary=final" });
  extraResponse();
  finish();
  const result = await read();
  expect(result.requestHeaders.values).not.toHaveProperty("Content-Type");
  expect(result.requestBody.parts[0].value).toBe("VISIBLE");
});

it("does not borrow an earlier hop's boundary while final metadata is missing", async () => {
  start({ "Content-Type": "multipart/form-data; boundary=first" });
  start({}, true);
  finish();
  extra({ "Content-Type": "multipart/form-data; boundary=first" });
  extraResponse();
  await expect(read()).rejects.toThrow(/metadata is unavailable/);
  expect(mock.debugger.sendCommand.mock.calls.some((args) =>
    args[1] === "Network.getRequestPostData")).toBe(false);
  extra({ "Content-Type": "multipart/form-data; boundary=final" });
  extraResponse();
  expect((await read()).requestBody.parts[0].value).toBe("VISIBLE");
});

it("parses using same-hop metadata that arrived during body retrieval", async () => {
  start({ "Content-Type": "multipart/form-data; boundary=before" });
  finish();
  let resolve!: (value: unknown) => void;
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Network.getRequestPostData"
      ? await new Promise((done) => { resolve = done; }) : {});
  const pending = read();
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  extra({ "Content-Type": "multipart/form-data; boundary=final" });
  resolve(formBody("final"));
  expect((await pending).requestBody.parts[0].value).toBe("VISIBLE");
});

it("revalidates binary MIME after late metadata rather than exposing text bytes", async () => {
  start({ "Content-Type": "application/octet-stream" });
  finish();
  let resolve!: (value: unknown) => void;
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Network.getRequestPostData"
      ? await new Promise((done) => { resolve = done; }) : {});
  const pending = read("base64");
  const rejected = expect(pending).rejects.toThrow(/unsupported/);
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  extra({ "Content-Type": "application/json" });
  resolve({ postData: '{"token":"SYNTHETIC_PRIVATE"}', base64Encoded: false });
  await rejected;
});

it("does not recover invalid actual MIME from truncated public header values", async () => {
  start({ "Content-Type": "application/octet-stream" });
  extra({ "Content-Type": "application/octet-stream" + "x".repeat(1100) });
  finish();
  await expect(read("base64")).rejects.toThrow(/unsupported/);
  expect(mock.debugger.sendCommand.mock.calls.some((args) =>
    args[1] === "Network.getRequestPostData")).toBe(false);
});

it("preserves base parsing metadata if ExtraInfo has no Content-Type field", async () => {
  start({ "Content-Type": "multipart/form-data; boundary=final" });
  extra({ "X-Ordinary": "available" });
  extraResponse();
  finish();
  expect((await read()).requestBody.parts[0].value).toBe("VISIBLE");
});
