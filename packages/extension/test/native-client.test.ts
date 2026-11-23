import { beforeEach, describe, expect, it, vi } from "vitest";

import { MockChromeEvent, createChromeMock } from "./chrome-mock.js";

describe("NativeBridgeClient", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
  });

  it("keeps heartbeats active, dispatches tools, and reconnects", async () => {
    const chromeMock = createChromeMock();
    const onMessage = new MockChromeEvent<[unknown]>();
    const onDisconnect = new MockChromeEvent<[]>();
    const postMessage = vi.fn();
    const port = { onMessage, onDisconnect, postMessage };
    chromeMock.runtime.connectNative.mockReturnValue(port);
    chromeMock.tabGroups.query.mockResolvedValue([
      { id: 2, title: "mie managed", windowId: 1 },
    ]);
    chromeMock.tabs.query.mockResolvedValue([
      { id: 5, url: "https://example.com", title: "Example", active: true },
    ]);
    vi.stubGlobal("chrome", chromeMock);
    const { NativeBridgeClient } = await import("../src/native-client.js");
    const client = new NativeBridgeClient();

    await client.start();
    expect(chromeMock.alarms.create).toHaveBeenCalledWith("mie-keepalive", {
      periodInMinutes: 0.5,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: "heartbeat",
      timestamp: expect.any(Number),
    });
    expect(postMessage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(postMessage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(postMessage).toHaveBeenCalledTimes(3);
    onMessage.emit({
      id: "c1:1:tabs",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(postMessage).toHaveBeenCalledWith({
      id: "c1:1:tabs",
      type: "tool_response",
      payload: {
        tabs: [
          {
            tabId: 5,
            ownerSessionId: null,
            ownerKind: null,
            url: "https://example.com",
            title: "Example",
            active: true,
          },
        ],
        relayOwnerId: null, extensionVersion: "0.9.0",
      },
    });

    onDisconnect.emit();
    await vi.advanceTimersByTimeAsync(250);
    expect(chromeMock.runtime.connectNative).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("starts the native link with no windows and serves an empty tab context", async () => {
    const chromeMock = createChromeMock();
    const onMessage = new MockChromeEvent<[unknown]>();
    const postMessage = vi.fn();
    chromeMock.runtime.connectNative.mockReturnValue({ onMessage, postMessage,
      onDisconnect: new MockChromeEvent<[]>() });
    chromeMock.windows.getAll.mockResolvedValue([]);
    chromeMock.tabGroups.query.mockRejectedValue(new Error("No current window"));
    vi.stubGlobal("chrome", chromeMock);
    const { NativeBridgeClient } = await import("../src/native-client.js");
    try {
      await expect(new NativeBridgeClient().start()).resolves.toBeUndefined();
      onMessage.emit({ id: "no-window", type: "tool_request",
        tool: "tabs_context", args: {} });
      await vi.advanceTimersByTimeAsync(1);
      expect(postMessage).toHaveBeenCalledWith({ id: "no-window",
        type: "tool_response", payload: { tabs: [], relayOwnerId: null, extensionVersion: "0.9.0" } });
      expect(chromeMock.tabGroups.query).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("backs off reconnects exponentially and resets after stability", async () => {
    const chromeMock = createChromeMock();
    const ports: Array<{
      onMessage: MockChromeEvent<[unknown]>;
      onDisconnect: MockChromeEvent<[]>;
      postMessage: ReturnType<typeof vi.fn>;
    }> = [];
    chromeMock.runtime.connectNative.mockImplementation(() => {
      const port = {
        onMessage: new MockChromeEvent<[unknown]>(),
        onDisconnect: new MockChromeEvent<[]>(),
        postMessage: vi.fn(),
      };
      ports.push(port);
      return port;
    });
    vi.stubGlobal("chrome", chromeMock);
    const { NativeBridgeClient } = await import("../src/native-client.js");
    const client = new NativeBridgeClient();
    const delays = [250, 500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

    await client.start();
    for (const [index, delay] of delays.entries()) {
      ports.at(-1)?.onDisconnect.emit();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(chromeMock.runtime.connectNative).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(chromeMock.runtime.connectNative).toHaveBeenCalledTimes(index + 2);
    }

    await vi.advanceTimersByTimeAsync(1_000);
    ports.at(-1)?.onDisconnect.emit();
    await vi.advanceTimersByTimeAsync(249);
    expect(chromeMock.runtime.connectNative).toHaveBeenCalledTimes(9);
    await vi.advanceTimersByTimeAsync(1);
    expect(chromeMock.runtime.connectNative).toHaveBeenCalledTimes(10);
    vi.useRealTimers();
  });

  it("resets relay event gating after native reconnect", async () => {
    const chromeMock = createChromeMock();
    const ports: Array<{
      onMessage: MockChromeEvent<[unknown]>;
      onDisconnect: MockChromeEvent<[]>;
      postMessage: ReturnType<typeof vi.fn>;
    }> = [];
    chromeMock.runtime.connectNative.mockImplementation(() => {
      const port = {
        onMessage: new MockChromeEvent<[unknown]>(),
        onDisconnect: new MockChromeEvent<[]>(),
        postMessage: vi.fn(),
      };
      ports.push(port);
      return port;
    });
    vi.stubGlobal("chrome", chromeMock);
    const { NativeBridgeClient } = await import("../src/native-client.js");
    const client = new NativeBridgeClient();

    await client.start();
    ports[0]?.onMessage.emit({ type: "relay_state", connected: true });
    await vi.advanceTimersByTimeAsync(0);
    chromeMock.debugger.onEvent.emit({ tabId: 3 }, "Page.frameNavigated", {});
    expect(cdpEvents(ports[0]?.postMessage)).toHaveLength(1);

    ports[0]?.onDisconnect.emit();
    await vi.advanceTimersByTimeAsync(250);
    chromeMock.debugger.onEvent.emit({ tabId: 3 }, "Page.loadEventFired", {});
    expect(cdpEvents(ports[1]?.postMessage)).toHaveLength(0);
    vi.useRealTimers();
  });
});

function cdpEvents(postMessage: ReturnType<typeof vi.fn> | undefined): unknown[] {
  return (postMessage?.mock.calls ?? [])
    .map(([frame]) => frame)
    .filter((frame) => frame?.type === "cdp_event");
}
