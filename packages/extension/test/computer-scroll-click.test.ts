import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => {
  vi.resetModules();
});

it.each([
  { mode: "reference", scrollX: 320, scrollY: 1415 },
  { mode: "coordinate", scrollX: 320, scrollY: 1415 },
  { mode: "reference", scrollX: -320, scrollY: 1415 },
  { mode: "coordinate", scrollX: -320, scrollY: 1415 },
  { mode: "reference", scrollX: 0, scrollY: -200 },
  { mode: "coordinate", scrollX: 0, scrollY: -200 },
])(
  "hit-tests $mode with scroll ($scrollX, $scrollY) in document coordinates",
  async ({ mode, scrollX, scrollY }) => {
    const mock = createChromeMock();
    mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
      if (method === "Runtime.evaluate") {
        return { result: { value: {
          width: 1280, height: 800, dpr: 2, scrollX, scrollY,
        } } };
      }
      if (method === "DOM.getContentQuads") {
        return { quads: [[600, 380, 800, 380, 800, 460, 600, 460]] };
      }
      if (method === "DOM.getNodeForLocation") return { backendNodeId: 8 };
      if (method === "DOM.describeNode") {
        return { node: { backendNodeId: 8, nodeName: "BUTTON" } };
      }
      return {};
    });
    vi.stubGlobal("chrome", mock);
    const { computer } = await import("../src/tools/computer.js");

    const result = await computer({ tabId: 3, action: "click",
      ...(mode === "reference" ? { backendNodeId: 8 }
        : { coordinate: [700, 420] as [number, number] }),
    });

    expect(mock.debugger.sendCommand).toHaveBeenCalledWith(
      { tabId: 3 }, "DOM.getNodeForLocation", {
        x: 700 + scrollX, y: 420 + scrollY,
      },
    );
    const inputCalls = mock.debugger.sendCommand.mock.calls.filter(
      ([, method]) => method === "Input.dispatchMouseEvent",
    );
    expect(inputCalls).toHaveLength(3);
    for (const call of inputCalls) {
      expect(call[2]).toMatchObject({ x: 700, y: 420 });
    }
    expect(result).toMatchObject({
      x: 700, y: 420, hit: { backendNodeId: 8, obscured: false },
    });
  },
);

it.each([
  { nodeName: "HTML", noted: true }, { nodeName: "BODY", noted: true },
  { nodeName: "BUTTON", noted: false },
])("notes a coordinate click that lands on $nodeName", async ({ nodeName, noted }) => {
  const mock = createChromeMock();
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Runtime.evaluate") {
      return { result: { value: {
        width: 1280, height: 800, dpr: 1, scrollX: 0, scrollY: 0,
      } } };
    }
    if (method === "DOM.getNodeForLocation") return { backendNodeId: 1 };
    if (method === "DOM.describeNode") return { node: { backendNodeId: 1, nodeName } };
    return {};
  });
  vi.stubGlobal("chrome", mock);
  const { computer } = await import("../src/tools/computer.js");
  const result = await computer({ tabId: 3, action: "click", coordinate: [5, 5] });
  const hit = (result as { hit: { note?: string } }).hit;
  expect(hit.note === undefined).toBe(!noted);
  if (noted) expect(hit.note).toContain("document root");
});
