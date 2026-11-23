import { beforeEach, describe, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

describe("CdpChannel", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("maps all five commands and preserves child sessionId", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabs.create.mockResolvedValue({
      id: 7,
      index: 0,
      windowId: 1,
      active: false,
      pinned: false,
    });
    chromeMock.debugger.sendCommand.mockImplementation(
      async (_target, method) =>
        method === "Runtime.evaluate" ? { result: { value: 2 } } : {},
    );
    vi.stubGlobal("chrome", chromeMock);
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const frames: unknown[] = [];
    const channel = new CdpChannel((frame) => frames.push(frame));

    await channel.handleCommand(command("1", "chrome.debugger.attach", {
      target: { tabId: 7 },
    }));
    await channel.handleCommand(command("2", "chrome.debugger.detach", {
      target: { tabId: 7 },
    }));
    await channel.handleCommand(command("3", "chrome.debugger.sendCommand", {
      target: { tabId: 7, sessionId: "child-1" },
      method: "Runtime.evaluate",
      params: { expression: "1+1" },
    }));
    await channel.handleCommand(command("4", "chrome.tabs.create", {
      createProperties: { url: "about:blank" },
    }));
    await channel.handleCommand(command("5", "chrome.tabs.remove", {
      tabIds: [7],
    }));

    expect(chromeMock.debugger.attach).toHaveBeenCalledOnce();
    expect(chromeMock.debugger.detach).toHaveBeenCalledWith({ tabId: 7 });
    expect(chromeMock.debugger.sendCommand).toHaveBeenCalledWith(
      { tabId: 7, sessionId: "child-1" },
      "Runtime.evaluate",
      { expression: "1+1" },
    );
    expect(chromeMock.tabs.group).toHaveBeenCalledWith({
      groupId: undefined,
      tabIds: 7,
    });
    expect(chromeMock.tabs.remove).toHaveBeenCalledWith([7]);
    const { closedTabRecords } = await import("../src/tools/tab-close-audit.js");
    expect(await closedTabRecords()).toMatchObject([{ tabId: 7, source: "mie",
      closerSessionId: null, result: "succeeded", closedAt: null }]);
    expect(frames).toEqual(
      expect.arrayContaining([
        { id: "3", type: "cdp_result", payload: { result: { value: 2 } } },
        expect.objectContaining({ id: "4", type: "cdp_result" }),
      ]),
    );
  });

  it("strips the browser marker and skips relay activity for it", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.sendCommand.mockResolvedValue({});
    vi.stubGlobal("chrome", chromeMock);
    const touch = vi.fn();
    vi.doMock("../src/tools/tab-activity.js", () => ({ touchRelayActivity: touch }));
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const channel = new CdpChannel(() => undefined);

    await channel.handleCommand(command("b", "chrome.debugger.sendCommand", {
      target: { tabId: 7, browser: true },
      method: "Runtime.evaluate",
      params: { expression: "navigator.userAgent" },
    }));
    expect(chromeMock.debugger.sendCommand).toHaveBeenCalledWith(
      { tabId: 7 }, "Runtime.evaluate", { expression: "navigator.userAgent" });
    expect(touch).not.toHaveBeenCalled();

    await channel.handleCommand(command("p", "chrome.debugger.sendCommand", {
      target: { tabId: 7 },
      method: "Runtime.evaluate",
      params: { expression: "1+1" },
    }));
    expect(touch).toHaveBeenCalledWith(7, expect.any(Function));
    vi.doUnmock("../src/tools/tab-activity.js");
  });

  it("owns relay-created tabs by the live relay connection", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabs.create.mockResolvedValue({
      id: 7, index: 0, windowId: 1, active: false, pinned: false,
    });
    vi.stubGlobal("chrome", chromeMock);
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const relay = await import("../src/tools/relay-owner.js");
    const channel = new CdpChannel(() => undefined);

    channel.setRelayConnected(true);
    const owner = relay.currentRelayOwner();
    await channel.handleCommand(command("t", "chrome.tabs.create", {
      createProperties: { url: "about:blank" },
    }));
    expect(owner).toMatch(/^[0-9a-f-]{36}$/);
    expect(chromeMock.storage.session.set).toHaveBeenCalledWith(
      { "mie.tab-owner.7": owner });
    channel.setRelayConnected(false);
    expect(relay.currentRelayOwner()).toBeNull();
  });

  it("preserves the original chrome error message", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.sendCommand.mockRejectedValue(
      new Error("No tab with id: 7"),
    );
    vi.stubGlobal("chrome", chromeMock);
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const frames: unknown[] = [];
    const channel = new CdpChannel((frame) => frames.push(frame));

    await channel.handleCommand(command("error", "chrome.debugger.sendCommand", {
      target: { tabId: 7 },
      method: "Runtime.evaluate",
      params: {},
    }));

    expect(frames).toContainEqual({
      id: "error",
      type: "cdp_result",
      error: { message: "No tab with id: 7" },
    });
  });

  it("unwraps the original chrome error from shared attach", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabs.get.mockRejectedValue(new Error("No tab with id: 7"));
    vi.stubGlobal("chrome", chromeMock);
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const frames: unknown[] = [];
    const channel = new CdpChannel((frame) => frames.push(frame));

    await channel.handleCommand(command("attach", "chrome.debugger.attach", {
      target: { tabId: 7 },
    }));

    expect(frames).toContainEqual({
      id: "attach",
      type: "cdp_result",
      error: { message: "No tab with id: 7" },
    });
  });

  it("gates debugger events but always reports detach and managed tabs", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabs.create.mockResolvedValue({
      id: 8,
      index: 0,
      windowId: 1,
      active: false,
      pinned: false,
    });
    vi.stubGlobal("chrome", chromeMock);
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const { createManagedTab } = await import("../src/tools/tabs.js");
    const frames: Array<{ event?: string }> = [];
    const channel = new CdpChannel((frame) => frames.push(frame));

    chromeMock.debugger.onEvent.emit({ tabId: 8 }, "Page.frameNavigated", {});
    expect(frames).toHaveLength(0);
    channel.setRelayConnected(true);
    chromeMock.debugger.onEvent.emit({ tabId: 8 }, "Page.frameNavigated", {});
    chromeMock.debugger.onEvent.emit({ targetId: "temporary-frame" },
      "DOM.documentUpdated", {});
    chromeMock.debugger.onDetach.emit({ targetId: "temporary-frame" }, "target_closed");
    expect(frames).toHaveLength(1);
    channel.setRelayConnected(false);
    chromeMock.debugger.onEvent.emit({ tabId: 8 }, "Page.loadEventFired", {});
    chromeMock.debugger.onDetach.emit({ tabId: 8 }, "canceled_by_user");
    await createManagedTab({ url: "about:blank" });
    chromeMock.tabs.onRemoved.emit(8, { windowId: 1, isWindowClosing: false });

    expect(frames.map(({ event }) => event)).toEqual([
      "chrome.debugger.onEvent",
      "chrome.debugger.onDetach",
      "chrome.tabs.onCreated",
      "chrome.tabs.onRemoved",
    ]);
  });

  it("reports a managed popup with its opener through the onCreated path", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabs.create.mockResolvedValue({ id: 8, windowId: 1 });
    vi.stubGlobal("chrome", chromeMock);
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const { createManagedTab } = await import("../src/tools/tabs.js");
    const sendFrame = vi.fn();
    new CdpChannel(sendFrame);
    await createManagedTab({});
    sendFrame.mockClear();
    const popup = { id: 9, windowId: 1, openerTabId: 8 };
    chromeMock.tabs.get.mockResolvedValue(popup);

    chromeMock.tabs.onCreated.emit(popup);

    await vi.waitFor(() => expect(sendFrame).toHaveBeenCalledExactlyOnceWith({
      type: "cdp_event",
      event: "chrome.tabs.onCreated",
      params: { tab: popup },
    }));
  });

  it("shares an existing debugger attach with the MCP path", async () => {
    const chromeMock = createChromeMock();
    vi.stubGlobal("chrome", chromeMock);
    const { CdpChannel } = await import("../src/cdp-channel.js");
    const { debuggerManager } = await import("../src/debugger.js");
    const channel = new CdpChannel(() => undefined);

    await debuggerManager.ensureAttached(3);
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    await channel.handleCommand(command("attach", "chrome.debugger.attach", {
      target: { tabId: 3 },
    }));

    expect(chromeMock.debugger.attach).toHaveBeenCalledOnce();
  });
});

function command(
  id: string,
  name:
    | "chrome.debugger.attach"
    | "chrome.debugger.detach"
    | "chrome.debugger.sendCommand"
    | "chrome.tabs.create"
    | "chrome.tabs.remove",
  params: Record<string, unknown>,
) {
  return { id, type: "cdp_command" as const, command: name, params };
}
