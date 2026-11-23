import { afterEach, expect, it, vi } from "vitest";
import { createChromeMock, MockChromeEvent } from "./chrome-mock.js";

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.resetModules(); });

it("does not attach or inject into an unmanaged tab before the tool rejects it", async () => {
  vi.resetModules(); vi.useFakeTimers();
  const mock = createChromeMock();
  const onMessage = new MockChromeEvent<[unknown]>();
  const postMessage = vi.fn();
  mock.runtime.connectNative.mockReturnValue({ onMessage, postMessage,
    onDisconnect: new MockChromeEvent<[]>() });
  vi.stubGlobal("chrome", mock);
  const { NativeBridgeClient } = await import("../src/native-client.js");
  await new NativeBridgeClient().start();
  onMessage.emit({ id: "unmanaged", type: "tool_request", tool: "inspect_element",
    args: { tabId: 99, backendNodeId: 1 }, timeout_ms: 1000 });
  await vi.advanceTimersByTimeAsync(201);
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
    id: "unmanaged", error: expect.objectContaining({
      code: "TOOL_ERROR", message: "The target tab is not managed by MIE.",
    }),
  }));
  expect(mock.debugger.attach).not.toHaveBeenCalled();
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
});
