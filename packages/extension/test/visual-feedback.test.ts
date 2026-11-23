import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

type Params = Record<string, unknown> | undefined;

function feedbackCommand(params: Params): Record<string, unknown> | undefined {
  const expression = String(params?.expression ?? "");
  if (!expression.includes("mie.visual-feedback")) return undefined;
  const match = /\)\((\{.*\})\)$/.exec(expression);
  return match ? JSON.parse(match[1]!) as Record<string, unknown> : undefined;
}

function setup(options: { moveMs?: number; feedbackFails?: boolean;
  captureFails?: boolean } = {}) {
  const mock = createChromeMock();
  const events: string[] = [];
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 3, groupId: 4 }]);
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    const command = feedbackCommand(params as Params);
    if (command) {
      events.push(`feedback:${command.kind}` +
        (command.kind === "visibility" ? `:${command.hidden}` : ""));
      if (options.feedbackFails) throw new Error("evaluate failed");
      return { result: { value: command.kind === "move" ? options.moveMs ?? 0 : 0 } };
    }
    if (method === "Input.dispatchMouseEvent") {
      events.push(`mouse:${(params as Params)?.type}`);
    } else if (method === "Input.insertText" || method === "Input.dispatchKeyEvent"
      || method === "Page.captureScreenshot") {
      events.push(method);
    }
    if (method === "Page.getFrameTree") return { frameTree: {
      frame: { id: "main", url: "http://fixture", loaderId: "stable" },
    } };
    if (method === "DOM.getDocument") return { root: { nodeName: "#document" } };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    if (method === "Runtime.callFunctionOn") return { result: { value:
      String(params?.functionDeclaration).includes("prepareTextFocus")
        ? { tag: "input" } : true } };
    if (method === "Runtime.evaluate"
      && String(params?.expression).includes("document.activeElement")) {
      return { result: { objectId: "focused" } };
    }
    if (method === "Runtime.evaluate") {
      return { result: { value: { width: 1280, height: 800, dpr: 1 } } };
    }
    if (method === "DOM.getNodeForLocation") return { backendNodeId: 8 };
    if (method === "DOM.describeNode") {
      return { node: { backendNodeId: 8,
        nodeName: params?.objectId ? "INPUT" : "BUTTON" } };
    }
    if (method === "Page.captureScreenshot") {
      if (options.captureFails) throw new Error("capture failed");
      return { data: "image" };
    }
    return {};
  });
  vi.stubGlobal("chrome", mock);
  return { events };
}

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("moves the pointer before the mouse sequence and ripples before pressing", async () => {
  const { events } = setup({ moveMs: 150 });
  const { computer } = await import("../src/tools/computer.js");

  const started = Date.now();
  await computer({ tabId: 3, action: "click", coordinate: [100, 50] });

  expect(Date.now() - started).toBeGreaterThanOrEqual(140);
  expect(events).toEqual([
    "feedback:move", "mouse:mouseMoved", "feedback:press",
    "mouse:mousePressed", "mouse:mouseReleased",
  ]);
});

it("moves the pointer to the wheel point before scrolling", async () => {
  const { events } = setup();
  const { computer } = await import("../src/tools/computer.js");

  await computer({ tabId: 3, action: "scroll", direction: "down", distance: 300 });

  expect(events).toEqual(["feedback:move", "mouse:mouseWheel"]);
});

it("dispatches the wheel at the given coordinate instead of the viewport center",
  async () => {
    const mock = createChromeMock();
    const wheels: Record<string, unknown>[] = [];
    mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
    mock.tabs.query.mockResolvedValue([{ id: 3, groupId: 4 }]);
    mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
      if (method === "Input.dispatchMouseEvent") wheels.push(params as Record<string, unknown>);
      if (method === "Runtime.evaluate") {
        return { result: { value: { width: 1728, height: 923, dpr: 1 } } };
      }
      return {};
    });
    vi.stubGlobal("chrome", mock);
    const { computer } = await import("../src/tools/computer.js");

    await computer({ tabId: 3, action: "scroll", direction: "down", distance: 300,
      coordinate: [1083, 680] });
    await computer({ tabId: 3, action: "scroll", direction: "right", distance: 120 });

    expect(wheels).toEqual([
      { type: "mouseWheel", x: 1083, y: 680, deltaX: 0, deltaY: 300 },
      { type: "mouseWheel", x: 864, y: 461.5, deltaX: 120, deltaY: 0 },
    ]);
  });

it.each([
  [{ action: "type", text: "hi" }, "Input.insertText"],
  [{ action: "key", key: "Enter" }, "Input.dispatchKeyEvent"],
] as const)("lights the page before %o", async (input, method) => {
  const { events } = setup();
  const { computer } = await import("../src/tools/computer.js");

  await computer({ tabId: 3, ...input });

  expect(events[0]).toBe("feedback:activity");
  expect(events[1]).toBe(method);
});

it("hides feedback while capturing and restores it", async () => {
  const { events } = setup();
  const { computer } = await import("../src/tools/computer.js");

  await computer({ tabId: 3, action: "screenshot" });

  expect(events).toEqual([
    "feedback:visibility:true", "Page.captureScreenshot", "feedback:visibility:false",
  ]);
});

it("restores feedback when capture fails", async () => {
  const { events } = setup({ captureFails: true });
  const { computer } = await import("../src/tools/computer.js");

  await expect(computer({ tabId: 3, action: "screenshot" })).rejects.toThrow();

  expect(events[events.length - 1]).toBe("feedback:visibility:false");
});

it("keeps clicking when feedback fails and logs the failure", async () => {
  const { events } = setup({ feedbackFails: true });
  const { computer } = await import("../src/tools/computer.js");

  const result = await computer({ tabId: 3, action: "click", coordinate: [100, 50] });

  expect(result).toMatchObject({ x: 100, y: 50, hit: { backendNodeId: 8 } });
  expect(events.filter((event) => event.startsWith("mouse:"))).toEqual([
    "mouse:mouseMoved", "mouse:mousePressed", "mouse:mouseReleased",
  ]);
  expect(console.warn).toHaveBeenCalledWith("Visual feedback failed.", expect.anything());
});
