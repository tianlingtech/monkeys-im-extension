import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChromeMock, MockChromeEvent } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
const dummy = "dummy-password-canary";
const input = { tabId: 1, backendNodeId: 2, secret: dummy,
  expectedOrigin: "https://example.test", expectedPathname: "/password" };

beforeEach(() => {
  vi.resetModules();
  mock = createChromeMock();
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Page.getFrameTree") {
      return { frameTree: { frame: { id: "main", url: "https://example.test/password" } } };
    }
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "DOM.resolveNode") return { object: { objectId: "password" } };
    if (method === "Runtime.callFunctionOn") return { result: { value: "ok" } };
    return {};
  });
  vi.stubGlobal("chrome", mock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("returns no password and resolves only in an isolated top-level world", async () => {
  const { setPasswordFromFile } = await import("../src/tools/password-input.js");
  expect(await setPasswordFromFile(input)).toEqual({ ok: true, backendNodeId: 2 });
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 1 },
    "DOM.resolveNode", { backendNodeId: 2, executionContextId: 1 });
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 1 },
    "Runtime.releaseObject", { objectId: "password" });
});

it.each([
  { result: { value: dummy } },
  { result: { value: "ok" }, exceptionDetails: { text: dummy } },
  { result: { value: "failed" } },
])("replaces malformed or exception responses with a fixed error", async (raw) => {
  const original = mock.debugger.sendCommand.getMockImplementation()!;
  mock.debugger.sendCommand.mockImplementation(async (target, method, params) =>
    method === "Runtime.callFunctionOn" ? raw : original(target, method, params));
  const { setPasswordFromFile } = await import("../src/tools/password-input.js");
  const error = await setPasswordFromFile(input).catch((error: unknown) => error);
  expect(error).toMatchObject({
    code: "SECRET_INPUT_FAILED",
    message: "Password input failed; its outcome may be unknown.",
  });
  expect(error).not.toHaveProperty("cause");
  expect(String(error)).not.toContain(dummy);
});

it("sanitizes cleanup errors even after a successful setter", async () => {
  const original = mock.debugger.sendCommand.getMockImplementation()!;
  mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    if (method === "Runtime.releaseObject") throw new Error(dummy);
    return original(target, method, params);
  });
  const { setPasswordFromFile } = await import("../src/tools/password-input.js");
  const error = await setPasswordFromFile(input).catch((error: unknown) => error);
  expect(error).toMatchObject({ code: "SECRET_INPUT_FAILED" });
  expect(error).not.toHaveProperty("cause");
  expect(String(error)).not.toContain(dummy);
});

it("rejects malformed native parameters without schema or value echo", async () => {
  vi.useFakeTimers();
  const onMessage = new MockChromeEvent<[unknown]>();
  const postMessage = vi.fn();
  mock.runtime.connectNative.mockReturnValue({ onMessage, postMessage,
    onDisconnect: new MockChromeEvent<[]>() });
  const { NativeBridgeClient } = await import("../src/native-client.js");
  await new NativeBridgeClient().start();
  onMessage.emit({ id: "secret", type: "tool_request", tool: "set_password_from_file",
    args: { ...input, [dummy]: true } });
  await vi.advanceTimersByTimeAsync(1);
  expect(postMessage).toHaveBeenCalledWith({ id: "secret", type: "tool_response",
    error: { code: "SECRET_INPUT_FAILED",
      message: "Password input failed; its outcome may be unknown." } });
  expect(JSON.stringify(postMessage.mock.calls)).not.toContain(dummy);
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
});
