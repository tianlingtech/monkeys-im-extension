import { beforeEach, describe, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

describe("P0 CDP tools", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("uses inverse DPR in screenshot clip and reports CSS viewport", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.debugger.sendCommand.mockImplementation(
      async (_target, method, params) => {
        if (method === "Runtime.evaluate") {
          return {
            result: {
              value: { width: 1280, height: 800, dpr: 2, scrollX: 0, scrollY: 640 },
            },
          };
        }
        if (method === "Page.captureScreenshot") {
          expect(params).toMatchObject({
            clip: { x: 0, y: 640, width: 1280, height: 800, scale: 0.5 },
          });
          return { data: "image-base64" };
        }
        return {};
      },
    );
    vi.stubGlobal("chrome", chromeMock);
    const { computer } = await import("../src/tools/computer.js");

    await expect(computer({ action: "screenshot", tabId: 3 })).resolves.toMatchObject({
      base64: "image-base64",
      mimeType: "image/png",
      width: 1280,
      height: 800,
      screenshotViewport: { x: 0, y: 0, width: 1280, height: 800 },
    });
  });

  it("scrolls to a backend node, probes the hit, and sends a real click", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.debugger.sendCommand.mockImplementation(
      async (_target, method, params) => {
        if (method === "Runtime.evaluate") {
          return { result: { value: { width: 1280, height: 800, dpr: 2 } } };
        }
        if (method === "DOM.getContentQuads") {
          return { quads: [[0, 0, 20, 0, 20, 10, 0, 10]] };
        }
        if (method === "DOM.getNodeForLocation") {
          return { backendNodeId: 9 };
        }
        if (method === "DOM.describeNode") {
          return {
            node: {
              backendNodeId: 9,
              nodeName: "DIV",
              attributes: ["class", "overlay"],
            },
          };
        }
        if (method === "DOM.resolveNode") {
          return { object: { objectId: `node-${params?.backendNodeId}` } };
        }
        if (method === "Runtime.callFunctionOn") {
          return { result: { value: false } };
        }
        return {};
      },
    );
    vi.stubGlobal("chrome", chromeMock);
    const { computer } = await import("../src/tools/computer.js");

    const result = await computer({
      action: "click",
      tabId: 3,
      backendNodeId: 8,
    });
    const methods = chromeMock.debugger.sendCommand.mock.calls
      .filter((call) => !String(call[2]?.expression).includes("mie.visual-feedback"))
      .map((call) => call[1]);

    expect(methods).toContain("DOM.scrollIntoViewIfNeeded");
    expect(methods.slice(-3)).toEqual([
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
      "Input.dispatchMouseEvent",
    ]);
    expect(result).toMatchObject({
      x: 10,
      y: 5,
      hit: { backendNodeId: 9, nodeName: "DIV", obscured: true },
    });
  });

  it("does not report a target descendant as obscuring the target", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.debugger.sendCommand.mockImplementation(
      async (_target, method, params) => {
        if (method === "Runtime.evaluate") {
          return { result: { value: { width: 1280, height: 800, dpr: 2 } } };
        }
        if (method === "DOM.getContentQuads") {
          return { quads: [[0, 0, 20, 0, 20, 10, 0, 10]] };
        }
        if (method === "DOM.getNodeForLocation") {
          return { backendNodeId: 9 };
        }
        if (method === "DOM.describeNode") {
          return {
            node: { backendNodeId: 9, nodeName: "SPAN", attributes: [] },
          };
        }
        if (method === "DOM.resolveNode") {
          return { object: { objectId: `node-${params?.backendNodeId}` } };
        }
        if (method === "Runtime.callFunctionOn") {
          return { result: { value: true } };
        }
        return {};
      },
    );
    vi.stubGlobal("chrome", chromeMock);
    const { computer } = await import("../src/tools/computer.js");

    const result = await computer({
      action: "click",
      tabId: 3,
      backendNodeId: 8,
    });

    expect(result).toMatchObject({
      hit: { backendNodeId: 9, nodeName: "SPAN", obscured: false },
    });
  });

  it("walks UA shadow hosts when classifying a hit", async () => {
    const chromeMock = createChromeMock();
    vi.stubGlobal("chrome", chromeMock);
    const { hitIsWithinTargetNode } = await import("../src/tools/computer.js");
    const host = fakeHitNode();
    const shadowHit = fakeHitNode(host);
    const target = fakeHitNode(undefined, (node) => node === host);
    const overlay = fakeHitNode();

    expect(hitIsWithinTargetNode.call(target, shadowHit)).toBe(true);
    expect(hitIsWithinTargetNode.call(target, overlay)).toBe(false);
  });

  it("matches a text-node target through its parent element", async () => {
    vi.stubGlobal("chrome", createChromeMock());
    const { hitIsWithinTargetNode } = await import("../src/tools/computer.js");
    const span = fakeHitNode();
    const text = { ...fakeHitNode(), nodeType: 3, parentNode: span };

    expect(hitIsWithinTargetNode.call(text, span)).toBe(true);
    expect(hitIsWithinTargetNode.call(text, fakeHitNode())).toBe(false);
  });

  it("matches a pseudo-element hit through its originating element", async () => {
    vi.stubGlobal("chrome", createChromeMock());
    const { hitIsWithinTargetNode } = await import("../src/tools/computer.js");
    const button = fakeHitNode();
    const pseudo = { element: button } as unknown as typeof button;

    expect(hitIsWithinTargetNode.call(button, pseudo)).toBe(true);
    expect(hitIsWithinTargetNode.call(fakeHitNode(), pseudo)).toBe(false);
  });

  it("sends complete CDP parameters for the Enter key", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    vi.stubGlobal("chrome", chromeMock);
    const { computer } = await import("../src/tools/computer.js");

    await computer({ action: "key", tabId: 3, key: "Enter" });
    const keyCalls = chromeMock.debugger.sendCommand.mock.calls.filter(
      (call) => call[1] === "Input.dispatchKeyEvent",
    );

    expect(keyCalls).toEqual([
      [
        { tabId: 3 },
        "Input.dispatchKeyEvent",
        {
          type: "keyDown",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          modifiers: 0,
          text: "\r",
          unmodifiedText: "\r",
        },
      ],
      [
        { tabId: 3 },
        "Input.dispatchKeyEvent",
        {
          type: "keyUp",
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          modifiers: 0,
        },
      ],
    ]);
  });

  it("holds until the timer expires and rejects overlapping key calls on the tab",
    async () => {
      vi.useFakeTimers();
      try {
        const chromeMock = createChromeMock();
        vi.stubGlobal("chrome", chromeMock);
        const { computer } = await import("../src/tools/computer.js");
        const calls = () => chromeMock.debugger.sendCommand.mock.calls
          .filter(([, method]) => method === "Input.dispatchKeyEvent")
          .map(([, , params]) => params?.type);
        const input = { action: "key", tabId: 3, key: "ArrowRight" } as const;
        const pending = computer({ ...input, holdMs: 120 });
        await vi.advanceTimersByTimeAsync(0);
        expect(calls()).toEqual(["keyDown"]);
        await expect(computer(input)).rejects.toThrow("Another key action");
        await vi.advanceTimersByTimeAsync(119);
        expect(calls()).toEqual(["keyDown"]);
        await vi.advanceTimersByTimeAsync(1);
        await expect(pending).resolves.toEqual({ key: "ArrowRight" });
        expect(calls()).toEqual(["keyDown", "keyUp"]);
      } finally {
        vi.useRealTimers();
      }
    });

  it("attempts key release after dispatch failure and clears the tab guard",
    async () => {
      const chromeMock = createChromeMock();
      vi.stubGlobal("chrome", chromeMock);
      const { computer } = await import("../src/tools/computer.js");
      chromeMock.debugger.sendCommand.mockImplementation(async (_, method, args) => {
        if (method === "Input.dispatchKeyEvent" && args?.type === "keyDown") {
          throw new Error("Fixture press error.");
        }
        return {};
      });
      const input = { action: "key", tabId: 3, key: "ArrowRight" } as const;
      await expect(computer({ ...input, holdMs: 120 }))
        .rejects.toThrow("Fixture press error.");
      expect(chromeMock.debugger.sendCommand).toHaveBeenCalledWith(
        { tabId: 3 }, "Input.dispatchKeyEvent", expect.objectContaining({ type: "keyUp" }),
      );
      chromeMock.debugger.sendCommand.mockResolvedValue({});
      await expect(computer(input)).resolves.toEqual({ key: "ArrowRight" });
    });

  it("does not send an old release to a replacement debugger connection", async () => {
    vi.useFakeTimers();
    try {
      const chromeMock = createChromeMock();
      vi.stubGlobal("chrome", chromeMock);
      const { computer } = await import("../src/tools/computer.js");
      const { debuggerManager } = await import("../src/debugger.js");
      const input = { action: "key", tabId: 3, key: "ArrowRight" } as const;
      const pending = expect(computer({ ...input, holdMs: 120 }))
        .rejects.toThrow(/debugger disconnected/);
      await vi.advanceTimersByTimeAsync(0);
      await debuggerManager.detach(3);
      const callsBeforeSecondKey = chromeMock.debugger.sendCommand.mock.calls.length;
      await expect(computer(input)).rejects.toThrow("Another key action");
      expect(chromeMock.debugger.sendCommand.mock.calls)
        .toHaveLength(callsBeforeSecondKey);
      await debuggerManager.ensureAttached(3);
      await vi.advanceTimersByTimeAsync(120);
      await pending;
      const keyTypes = chromeMock.debugger.sendCommand.mock.calls
        .filter(([, method]) => method === "Input.dispatchKeyEvent")
        .map(([, , args]) => args?.type);
      expect(keyTypes).toEqual(["keyDown"]);
      await expect(computer(input)).resolves.toEqual({ key: "ArrowRight" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("formats AX nodes with refs and appends viewport dimensions", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.debugger.sendCommand.mockImplementation(async (_target, method) => {
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            {
              role: { value: "button" },
              name: { value: "Save" },
              backendDOMNodeId: 12,
              properties: [{ name: "focused", value: { value: true } }],
            },
          ],
        };
      }
      if (method === "Runtime.evaluate") {
        return { result: { value: { width: 900, height: 700 } } };
      }
      return {};
    });
    vi.stubGlobal("chrome", chromeMock);
    const { readPage } = await import("../src/tools/read-page.js");

    const result = await readPage({ tabId: 3, maxChars: 50_000 });

    expect(result.content).toContain('button "Save" [ref_12] focused=true');
    expect(result.content).toContain("Viewport: 900x700");
  });

  it("renders AX nodes in tree order with indentation and drops echoed text", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.debugger.sendCommand.mockImplementation(async (_target, method) => {
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            {
              nodeId: "1",
              childIds: ["3", "2"],
              role: { value: "RootWebArea" },
              name: { value: "Page" },
              backendDOMNodeId: 1,
            },
            {
              nodeId: "2",
              parentId: "1",
              childIds: ["4", "5"],
              role: { value: "link" },
              name: { value: "English 7,000+ articles" },
              backendDOMNodeId: 2,
            },
            {
              nodeId: "3",
              parentId: "1",
              childIds: [],
              role: { value: "searchbox" },
              name: { value: "Search" },
              backendDOMNodeId: 3,
            },
            {
              nodeId: "4",
              parentId: "2",
              role: { value: "StaticText" },
              name: { value: "English" },
              backendDOMNodeId: 4,
            },
            {
              nodeId: "5",
              parentId: "2",
              role: { value: "StaticText" },
              name: { value: "Unrelated caption" },
              backendDOMNodeId: 5,
            },
          ],
        };
      }
      if (method === "Runtime.evaluate") {
        return { result: { value: { width: 900, height: 700 } } };
      }
      return {};
    });
    vi.stubGlobal("chrome", chromeMock);
    const { readPage } = await import("../src/tools/read-page.js");

    const result = await readPage({ tabId: 3, maxChars: 50_000 });

    expect(result.content).toBe(
      [
        'RootWebArea "Page" [ref_1]',
        '  searchbox "Search" [ref_3]',
        '  link "English 7,000+ articles" [ref_2]',
        '    StaticText "Unrelated caption" [ref_5]',
        "Viewport: 900x700",
      ].join("\n"),
    );
  });

  it("keeps valid AX nodes when a property has no computed value", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.debugger.sendCommand.mockImplementation(async (_target, method) => {
      if (method === "Accessibility.getFullAXTree") {
        return {
          nodes: [
            null,
            {
              role: { type: "role", value: "textbox" },
              name: { type: "computedString", value: "Email" },
              backendDOMNodeId: 20,
              properties: [
                { name: "focused", value: { type: "boolean", value: false } },
                { name: "value", value: { type: "valueUndefined" } },
                { name: 42, value: { value: "invalid property" } },
              ],
            },
            {
              role: { value: "button" },
              name: { value: "Submit" },
              backendDOMNodeId: 21,
            },
          ],
        };
      }
      if (method === "Runtime.evaluate") {
        return { result: { value: { width: 800, height: 600 } } };
      }
      return {};
    });
    vi.stubGlobal("chrome", chromeMock);
    const { readPage } = await import("../src/tools/read-page.js");

    const result = await readPage({ tabId: 3, maxChars: 50_000 });

    expect(result.content).toContain(
      'textbox "Email" [ref_20] focused=false',
    );
    expect(result.content).toContain('button "Submit" [ref_21]');
    expect(result.content).not.toContain("value=undefined");
    expect(result.content).toContain("Viewport: 800x600");
  });

  it("waits for the requested CDP lifecycle event before returning", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.tabs.update.mockResolvedValue({ id: 3 });
    chromeMock.tabs.get.mockResolvedValue({
      id: 3,
      url: "https://example.com/final",
      title: "Final",
    });
    vi.stubGlobal("chrome", chromeMock);
    const { navigate } = await import("../src/tools/navigate.js");

    let settled = false;
    const navigation = navigate({
      tabId: 3,
      url: "https://example.com",
      waitUntil: "domcontentloaded",
    }).then((value) => {
      settled = true;
      return value;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    chromeMock.debugger.onEvent.emit(
      { tabId: 3 },
      "Page.domContentEventFired",
      {},
    );

    await expect(navigation).resolves.toEqual({
      tabId: 3,
      url: "https://example.com/final",
      title: "Final",
    });
  });

  it("uses the tabs complete event for load navigation", async () => {
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    chromeMock.tabs.update.mockResolvedValue({ id: 3 });
    chromeMock.tabs.get.mockResolvedValue({
      id: 3,
      url: "https://example.com/final",
      title: "Final",
    });
    vi.stubGlobal("chrome", chromeMock);
    const { navigate } = await import("../src/tools/navigate.js");

    const navigation = navigate({
      tabId: 3,
      url: "https://example.com",
      waitUntil: "load",
    });
    await new Promise((resolve) => setImmediate(resolve));
    chromeMock.tabs.onUpdated.emit(3, { status: "complete" }, { id: 3 });

    await expect(navigation).resolves.toMatchObject({
      tabId: 3,
      url: "https://example.com/final",
    });
  });

  it("times out navigation without accumulating listeners", async () => {
    vi.useFakeTimers();
    const chromeMock = createChromeMock();
    chromeMock.debugger.getTargets.mockResolvedValue([
      { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
    ]);
    vi.stubGlobal("chrome", chromeMock);
    const { navigate } = await import("../src/tools/navigate.js");

    const counts = () => [chromeMock.debugger.onEvent.listenerCount,
      chromeMock.debugger.onDetach.listenerCount, chromeMock.tabs.onRemoved.listenerCount,
      chromeMock.tabs.onUpdated.listenerCount];
    const baseline = counts();
    for (const _attempt of [0, 1]) {
      const navigation = navigate(
        {
          tabId: 3,
          url: "https://example.com",
          waitUntil: "load",
        },
        600,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(counts()).toEqual(baseline.map(count => count + 1));
      const rejection = expect(navigation).rejects.toMatchObject({
        code: "TOOL_ERROR",
      });
      await vi.advanceTimersByTimeAsync(100);
      await rejection;
      expect(counts()).toEqual(baseline);
    }
    vi.useRealTimers();
  });

  it("returns TAB_GONE when closing a missing tab", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabs.get.mockRejectedValue(new Error("No tab with id: 77"));
    vi.stubGlobal("chrome", chromeMock);
    const { tabsClose } = await import("../src/tools/tabs.js");

    await expect(tabsClose({ tabIds: [77] })).rejects.toMatchObject({
      code: "TAB_GONE",
    });
    expect(chromeMock.tabs.remove).not.toHaveBeenCalled();
  });

  it("creates an automatable background tab by default", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabs.create.mockResolvedValue({ id: 8, windowId: 2 });
    vi.stubGlobal("chrome", chromeMock);
    const { tabsCreate } = await import("../src/tools/tabs.js");

    await expect(tabsCreate({})).resolves.toEqual({ tabId: 8, ownerSessionId: null });
    expect(chromeMock.tabs.create).toHaveBeenCalledWith({
      active: false,
      url: "about:blank",
    });
    expect(chromeMock.tabs.group).toHaveBeenCalledWith({
      groupId: undefined,
      tabIds: 8,
    });
    expect(chromeMock.tabGroups.update).toHaveBeenCalledWith(1, {
      title: "mie managed",
    });
  });

  it("lists only tabs in mie managed groups", async () => {
    const chromeMock = createChromeMock();
    chromeMock.tabGroups.query.mockResolvedValue([
      { id: 4, title: "mie managed", windowId: 1 },
    ]);
    chromeMock.tabs.query.mockResolvedValue([
      { id: 8, url: "https://example.com", title: "Example", active: false },
    ]);
    vi.stubGlobal("chrome", chromeMock);
    const { tabsContext } = await import("../src/tools/tabs.js");

    await expect(tabsContext()).resolves.toEqual({
      tabs: [
        {
          tabId: 8,
          url: "https://example.com",
          title: "Example",
          ownerSessionId: null,
          ownerKind: null,
          active: false,
        },
      ],
      relayOwnerId: null, extensionVersion: "0.9.0",
    });
    expect(chromeMock.tabs.query).toHaveBeenCalledWith({ groupId: 4 });
  });
});

describe("managed popup tabs", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  async function setup() {
    const chromeMock = createChromeMock();
    chromeMock.tabs.create.mockResolvedValue({ id: 8, windowId: 2 });
    chromeMock.tabs.get.mockResolvedValue({ id: 9, windowId: 2, openerTabId: 8 });
    vi.stubGlobal("chrome", chromeMock);
    const tabs = await import("../src/tools/tabs.js");
    await tabs.tabsCreate({});
    chromeMock.tabs.get.mockClear();
    chromeMock.tabs.group.mockClear();
    chromeMock.tabGroups.update.mockClear();
    const created = vi.fn();
    const removed = vi.fn();
    tabs.onManagedTabCreated(created);
    tabs.onManagedTabRemoved(removed);
    return { chromeMock, created, removed };
  }

  it("groups a popup before tracking and notifying, then ignores repeats", async () => {
    const { chromeMock, created, removed } = await setup();
    let finishGrouping!: (groupId: number) => void;
    chromeMock.tabs.group.mockReturnValue(new Promise((resolve) => {
      finishGrouping = resolve;
    }));
    const popup = { id: 9, windowId: 3, openerTabId: 8 };
    chromeMock.tabs.get.mockResolvedValue(popup);

    chromeMock.tabs.onCreated.emit(popup);
    await new Promise((resolve) => setImmediate(resolve));
    expect(chromeMock.tabGroups.query).toHaveBeenLastCalledWith({
      title: "mie managed", windowId: 3,
    });
    expect(chromeMock.tabs.group).toHaveBeenCalledWith({
      groupId: undefined, tabIds: 9,
    });
    expect(created).not.toHaveBeenCalled();
    finishGrouping(2);
    await vi.waitFor(() => expect(created).toHaveBeenCalledExactlyOnceWith(popup));
    expect(chromeMock.tabGroups.update).toHaveBeenCalledWith(2, {
      title: "mie managed",
    });
    chromeMock.tabs.onCreated.emit(popup);
    await new Promise((resolve) => setImmediate(resolve));
    expect(chromeMock.tabs.group).toHaveBeenCalledOnce();
    expect(created).toHaveBeenCalledOnce();
    chromeMock.tabs.onRemoved.emit(9, { windowId: 3, isWindowClosing: false });
    expect(removed).toHaveBeenCalledOnce();
  });

  it.each([undefined, 99])("ignores an unmanaged opener %s", async (openerTabId) => {
    const { chromeMock, created, removed } = await setup();
    chromeMock.tabs.onCreated.emit({ id: 9, windowId: 2, openerTabId });
    chromeMock.webNavigation.onCreatedNavigationTarget.emit({
      tabId: 9, sourceTabId: openerTabId,
    });
    await new Promise((resolve) => setImmediate(resolve));
    chromeMock.tabs.onRemoved.emit(9, { windowId: 2, isWindowClosing: false });

    expect(chromeMock.tabs.group).not.toHaveBeenCalled();
    expect(chromeMock.tabs.get).not.toHaveBeenCalled();
    expect(created).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
  });

  it("reuses the existing managed group for an already grouped popup", async () => {
    const { chromeMock, created } = await setup();
    chromeMock.tabGroups.query.mockResolvedValue([
      { id: 4, title: "mie managed", windowId: 2 },
    ]);
    const popup = {
      id: 9, windowId: 2, groupId: 4, openerTabId: 8,
    };
    chromeMock.tabs.get.mockResolvedValue(popup);
    chromeMock.tabs.onCreated.emit(popup);
    await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());

    expect(chromeMock.tabs.group).toHaveBeenCalledWith({ groupId: 4, tabIds: 9 });
    expect(chromeMock.tabGroups.update).not.toHaveBeenCalled();
  });

  it("tracks a background source despite an unrelated tab strip opener", async () => {
    const { chromeMock, created, removed } = await setup();
    const popup = { id: 9, windowId: 2, openerTabId: 99 };
    chromeMock.tabs.get.mockResolvedValue(popup);
    chromeMock.tabs.onCreated.emit(popup);
    chromeMock.webNavigation.onCreatedNavigationTarget.emit({
      tabId: 9, sourceTabId: 8,
    });

    await vi.waitFor(() => expect(created).toHaveBeenCalledExactlyOnceWith(popup));
    expect(chromeMock.tabs.get).toHaveBeenCalledExactlyOnceWith(9);
    expect(chromeMock.tabs.group).toHaveBeenCalledOnce();
    chromeMock.tabs.onRemoved.emit(9, { windowId: 2, isWindowClosing: false });
    expect(removed).toHaveBeenCalledOnce();
  });

  it.each(["navigation", "tab"])(
    "deduplicates both signals while grouping when %s arrives first",
    async (first) => {
      const { chromeMock, created } = await setup();
      let finishGrouping!: (groupId: number) => void;
      chromeMock.tabs.group.mockReturnValue(new Promise((resolve) => {
        finishGrouping = resolve;
      }));
      const signals = {
        navigation: () => chromeMock.webNavigation.onCreatedNavigationTarget.emit({
          tabId: 9, sourceTabId: 8,
        }),
        tab: () => chromeMock.tabs.onCreated.emit({ id: 9, openerTabId: 8 }),
      };
      const second = first === "navigation" ? "tab" : "navigation";
      signals[first]();
      await new Promise((resolve) => setImmediate(resolve));
      signals[second]();
      await new Promise((resolve) => setImmediate(resolve));
      expect(chromeMock.tabs.get).toHaveBeenCalledExactlyOnceWith(9);
      expect(chromeMock.tabs.group).toHaveBeenCalledOnce();
      expect(created).not.toHaveBeenCalled();
      finishGrouping(1);
      await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
      signals[second]();
      await new Promise((resolve) => setImmediate(resolve));
      expect(chromeMock.tabs.group).toHaveBeenCalledOnce();
      expect(created).toHaveBeenCalledOnce();
    },
  );

  it("does not track a popup removed while grouping is pending", async () => {
    const { chromeMock, created, removed } = await setup();
    let finishGrouping!: (groupId: number) => void;
    chromeMock.tabs.group.mockReturnValue(new Promise((resolve) => {
      finishGrouping = resolve;
    }));
    chromeMock.tabs.onCreated.emit({ id: 9, openerTabId: 8 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(chromeMock.tabs.group).toHaveBeenCalledOnce();

    chromeMock.tabs.onRemoved.emit(9, { windowId: 2, isWindowClosing: false });
    finishGrouping(1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(created).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
    chromeMock.tabs.onCreated.emit({ id: 10, openerTabId: 9 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(chromeMock.tabs.get).toHaveBeenCalledExactlyOnceWith(9);
    expect(chromeMock.tabs.group).toHaveBeenCalledOnce();
  });

  it.each(["get", "group"])(
    "reports %s failure without tracking or closing the popup",
    async (operation) => {
      const { chromeMock, created, removed } = await setup();
      const error = new Error("Popup grouping failed.");
      const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        chromeMock.tabs[operation].mockRejectedValueOnce(error);
        chromeMock.tabs.onCreated.emit({ id: 9, windowId: 2, openerTabId: 8 });
        await vi.waitFor(() => expect(report).toHaveBeenCalledWith(
          "Managed popup tracking failed.", error,
        ));
        chromeMock.tabs.onRemoved.emit(9, { windowId: 2, isWindowClosing: false });

        expect(chromeMock.tabs.remove).not.toHaveBeenCalled();
        expect(created).not.toHaveBeenCalled();
        expect(removed).not.toHaveBeenCalled();
        chromeMock.tabs.onCreated.emit({ id: 9, windowId: 2, openerTabId: 8 });
        await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
        expect(chromeMock.tabs.get).toHaveBeenCalledTimes(2);
        expect(chromeMock.tabs.get).toHaveBeenLastCalledWith(9);
      } finally {
        report.mockRestore();
      }
    },
  );
});

interface FakeHitNode {
  contains(node: FakeHitNode): boolean;
  getRootNode(): { host?: FakeHitNode };
}

function fakeHitNode(
  host?: FakeHitNode,
  contains: (node: FakeHitNode) => boolean = () => false,
): FakeHitNode {
  return {
    contains,
    getRootNode: () => (host ? { host } : {}),
  };
}
