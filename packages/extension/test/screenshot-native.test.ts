import { afterEach, expect, it, vi } from "vitest";
import { createChromeMock, MockChromeEvent } from "./chrome-mock.js";

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("returns structured diagnostics on native errors and reads without page effects", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const mock = createChromeMock();
  const onMessage = new MockChromeEvent<[unknown]>();
  const postMessage = vi.fn();
  mock.runtime.connectNative.mockReturnValue({ onMessage, postMessage,
    onDisconnect: new MockChromeEvent<[]>() });
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 3, groupId: 4 }]);
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    if (method === "Page.captureScreenshot") throw new Error("Capture failed.");
    if (method !== "Runtime.evaluate") return {};
    const value = String(params?.expression).includes("mie.visual-feedback") ? 0
      : { width: 390, height: 844, dpr: 1 };
    return { result: { value } };
  });
  vi.stubGlobal("chrome", mock);
  const { NativeBridgeClient } = await import("../src/native-client.js");
  await new NativeBridgeClient().start();
  onMessage.emit({ id: "capture", type: "tool_request", tool: "computer",
    args: { tabId: 3, action: "screenshot" }, timeout_ms: 1000 });
  await vi.advanceTimersByTimeAsync(250);
  const frame = postMessage.mock.calls.map(([value]) => value)
    .find((value) => value.id === "capture");
  expect(frame).toMatchObject({ error: { code: "TOOL_ERROR", message: "Capture failed.",
    data: { diagnosticId: expect.any(String) } } });
  const diagnosticId = frame.error.data.diagnosticId;
  mock.debugger.sendCommand.mockClear(); mock.debugger.attach.mockClear();
  mock.tabs.get.mockClear(); mock.tabs.update.mockClear(); mock.tabs.query.mockClear();
  onMessage.emit({ id: "read", type: "tool_request", tool: "screenshot_diagnostics",
    args: { tabId: 3, diagnosticId }, timeout_ms: 1000 });
  await vi.advanceTimersByTimeAsync(0);
  expect(postMessage.mock.calls.map(([value]) => value).find((value) => value.id === "read"))
    .toMatchObject({ payload: { records: [{ diagnosticId, callerOutcome: "error" }] } });
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
  expect(mock.debugger.attach).not.toHaveBeenCalled();
  expect(mock.tabs.get).not.toHaveBeenCalled();
  expect(mock.tabs.update).not.toHaveBeenCalled();
  expect(mock.tabs.query).not.toHaveBeenCalled();
});
