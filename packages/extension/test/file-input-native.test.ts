import { afterEach, expect, it, vi } from "vitest";

import { createChromeMock, MockChromeEvent } from "./chrome-mock.js";

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

it("accepts prepared files through the native port and rejects missing metadata", async () => {
  vi.resetModules();
  vi.useFakeTimers();
  const mock = createChromeMock();
  const onMessage = new MockChromeEvent<[unknown]>();
  const postMessage = vi.fn();
  mock.runtime.connectNative.mockReturnValue({ onMessage, postMessage,
    onDisconnect: new MockChromeEvent<[]>() });
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Page.getFrameTree") {
      return { frameTree: { frame: { id: "main", url: "http://fixture" } } };
    }
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "DOM.resolveNode") return { object: { objectId: "file-control" } };
    if (method === "Runtime.callFunctionOn") {
      return { result: { value: { connected: true, disabled: false,
        multiple: true, directory: false, fileCount: 0, files: [] } } };
    }
    return {};
  });
  vi.stubGlobal("chrome", mock);
  const { NativeBridgeClient } = await import("../src/native-client.js");
  await new NativeBridgeClient().start();
  onMessage.emit({ id: "prepared", type: "tool_request", tool: "set_input_files",
    args: { tabId: 1, backendNodeId: 2, files: [], verifiedFiles: [] } });
  await vi.advanceTimersByTimeAsync(1);
  expect(postMessage).toHaveBeenCalledWith({ id: "prepared", type: "tool_response",
    payload: { content: JSON.stringify({ backendNodeId: 2, files: [], cleared: true,
      verification: "current-state", inputState: "cleared" }) } });
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 1 },
    "Runtime.releaseObject", { objectId: "file-control" });
  mock.debugger.sendCommand.mockClear();
  onMessage.emit({ id: "unprepared", type: "tool_request", tool: "set_input_files",
    args: { tabId: 1, backendNodeId: 2, files: [] } });
  await vi.advanceTimersByTimeAsync(1);
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
    id: "unprepared", error: expect.objectContaining({ code: "TOOL_ERROR" }),
  }));
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
});
