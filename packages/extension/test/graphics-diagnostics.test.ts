import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GraphicsDiagnosticsInputSchema } from "@mie/tool-defs/schemas";
import { createChromeMock } from "./chrome-mock.js";
let mock: ReturnType<typeof createChromeMock>;
let remote = false;
let changed = false;
let malformed = false;
let exception = false;
let value: object;
beforeEach(() => {
  vi.resetModules();
  remote = false; changed = false; malformed = false; exception = false;
  value = { visibilityScope: "frame_local_css_and_viewport",
    viewport: { width: 400, height: 300, devicePixelRatio: 2 },
    canvases: [], scannedElements: 2, truncated: false };
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 1, windowId: 1 }]);
  mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    const main = !target.targetId;
    if (method === "Page.getFrameTree") return { frameTree: {
      frame: { id: main ? "main" : "opaque", url: "https://private.test/?token=canary",
        loaderId: main ? "root" : changed ? "new" : "first" },
      ...(main ? { childFrames: [{ frame: { id: "opaque", url: "about:srcdoc",
        loaderId: changed ? "new" : "first" } }] } : {}),
    } };
    if (method === "DOM.getDocument") return { root: { nodeName: "#document",
      ...(main ? { children: [{ nodeName: "IFRAME", frameId: "opaque",
        ...(!remote ? { contentDocument: { nodeName: "#document" } } : {}) }] } : {}),
    } };
    if (method === "DOM.getFrameOwner") return { backendNodeId: 99 };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 77 };
    if (method === "Runtime.evaluate") {
      expect(params.contextId).toBe(77);
      expect(params.expression).not.toContain("getContext(");
      if (exception) return { exceptionDetails: { text: "credential-canary" } };
      const result = malformed ? { ...value, privateText: "credential-canary" } : value;
      return { result: { value: result } };
    }
    return {};
  });
});
afterEach(() => vi.unstubAllGlobals());

it.each([false, true])("reads a selected local/OOPIF scope with fixed numeric output, remote=%s", async (isRemote) => {
  remote = isRemote;
  const { graphicsDiagnostics } = await import("../src/tools/graphics-diagnostics.js");
  const result = await graphicsDiagnostics(GraphicsDiagnosticsInputSchema.parse({
    tabId: 1, frameId: "opaque",
  }));
  expect(JSON.parse(String(result.content))).toMatchObject({ frameId: "opaque",
    canvases: [], viewport: { width: 400 } });
  expect(JSON.stringify(result)).not.toContain("private.test");
  expect(JSON.stringify(result)).not.toContain("canary");
  expect(mock.debugger.sendCommand.mock.calls.some(([_target, method, params]) =>
    method === "Page.createIsolatedWorld" && params.frameId === "opaque")).toBe(true);
  if (isRemote) expect(mock.debugger.detach).toHaveBeenCalledWith({ targetId: "opaque" });
});

it.each(["unknown-field", "page-exception"])("fails without echoing private data: %s", async (mode) => {
  malformed = mode === "unknown-field";
  exception = mode === "page-exception";
  const { graphicsDiagnostics } = await import("../src/tools/graphics-diagnostics.js");
  await graphicsDiagnostics(GraphicsDiagnosticsInputSchema.parse({ tabId: 1 }))
    .then(() => { throw new Error("Unexpected success."); }, (error) => {
      expect(String(error)).not.toContain("credential-canary");
      expect(String(error)).toMatch(/Invalid graphics|Page evaluation/);
    });
});

it("rejects results from a frame that navigates during evaluation", async () => {
  const original = mock.debugger.sendCommand.getMockImplementation()!;
  mock.debugger.sendCommand.mockImplementation(async (...args) => {
    const result = await original(...args);
    if (args[1] === "Runtime.evaluate") changed = true;
    return result;
  });
  const { graphicsDiagnostics } = await import("../src/tools/graphics-diagnostics.js");
  await expect(graphicsDiagnostics(GraphicsDiagnosticsInputSchema.parse({
    tabId: 1, frameId: "opaque",
  }))).rejects.toThrow("Frame document changed");
});
