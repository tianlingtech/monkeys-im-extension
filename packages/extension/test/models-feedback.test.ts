import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { FindInputSchema, ReadConsoleMessagesInputSchema,
  ComputerInputSchema, ScreenshotViewportSchema } from "@mie/tool-defs/schemas";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
beforeEach(() => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
});
afterEach(() => vi.useRealTimers());

it("validates new input boundaries and preserves optional defaults", () => {
  expect(ComputerInputSchema.parse({ tabId: 1, action: "type", text: "ok",
    backendNodeId: 4, frameId: "frame" }).backendNodeId).toBe(4);
  for (const extra of [{ frameId: "frame" }, { coordinate: [1, 2] }]) {
    expect(ComputerInputSchema.safeParse({ tabId: 1, action: "type", text: "ok",
      ...extra }).success).toBe(false);
  }
  for (const timeoutMs of [-1, 20_001, 0.5]) {
    expect(FindInputSchema.safeParse({ tabId: 1, role: "textbox", timeoutMs })
      .success).toBe(false);
  }
  expect(FindInputSchema.parse({ tabId: 1, role: "textbox" }).timeoutMs)
    .toBeUndefined();
  expect(ScreenshotViewportSchema.safeParse({ x: 0, y: 0,
    width: Infinity, height: 100 }).success).toBe(false);
});

it("waits for a matching nth node and keeps zero-wait output compatible", async () => {
  vi.useFakeTimers();
  let calls = 0;
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method !== "Accessibility.getFullAXTree") return {};
    return { nodes: Array.from({ length: ++calls >= 3 ? 2 : 1 }, (_, i) => ({
      nodeId: String(i), backendDOMNodeId: i + 1,
      role: { value: "textbox" }, name: { value: "" },
    })) };
  });
  const { find } = await import("../src/tools/find.js");
  const result = find(FindInputSchema.parse({ tabId: 1, role: "textbox",
    nth: 1, timeoutMs: 1000 }));
  await vi.advanceTimersByTimeAsync(220);
  expect(await result).toMatchObject({ matched: true, timedOut: false,
    content: '[ref_2] textbox ""' });
  expect(await find(FindInputSchema.parse({ tabId: 1, role: "textbox",
    timeoutMs: 0 }))).toEqual({ content: '[ref_1] textbox ""\n[ref_2] textbox ""' });
});

it("bounds pending AX reads and stops scheduling after the deadline", async () => {
  vi.useFakeTimers();
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Accessibility.getFullAXTree") return await new Promise(() => {});
    return {};
  });
  const { find } = await import("../src/tools/find.js");
  const result = find(FindInputSchema.parse({ tabId: 1, role: "button",
    timeoutMs: 50 }));
  await vi.advanceTimersByTimeAsync(50);
  expect(await result).toMatchObject({ matched: false, timedOut: true });
  const count = mock.debugger.sendCommand.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(mock.debugger.sendCommand.mock.calls).toHaveLength(count);
});

it("does not retry real find failures", async () => {
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Accessibility.getFullAXTree") throw new Error("AX failed.");
    return {};
  });
  const { find } = await import("../src/tools/find.js");
  await expect(find(FindInputSchema.parse({ tabId: 1, role: "button",
    timeoutMs: 1000 }))).rejects.toThrow("AX failed.");
});

it("filters known extension console sources without removing page or unknown logs", async () => {
  const { readConsoleMessages } = await import("../src/tools/observability.js");
  const read = async (extra = {}) => JSON.parse((await readConsoleMessages(
    ReadConsoleMessagesInputSchema.parse({ tabId: 1, ...extra }),
  )).content);
  await read();
  for (const url of ["chrome-extension://fixture/content.js", "https://fixture/page", ""]) {
    mock.debugger.onEvent.emit({ tabId: 1 }, "Runtime.consoleAPICalled", {
      type: "warning", args: [{ type: "string", value: "same message" }],
      stackTrace: { callFrames: [{ url }] },
    });
  }
  expect((await read()).entries).toHaveLength(3);
  expect((await read({ excludeExtensions: true })).entries).toHaveLength(2);
  expect((await read({ excludeExtensions: true, limit: 1, clear: true })).entries)
    .toHaveLength(1);
  expect((await read()).entries).toEqual([]);
});

it("preserves viewport clip geometry independently of scale, scroll and DPR", async () => {
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Runtime.evaluate") return { result: { value: {
      width: 1280, height: 800, dpr: 2, scrollX: 20, scrollY: 400,
    } } };
    if (method === "Page.captureScreenshot") return { data: "image" };
    return {};
  });
  const { computer } = await import("../src/tools/computer.js");
  expect(await computer({ tabId: 1, action: "screenshot", scale: 0.6,
    clip: { x: 10, y: 20, width: 101, height: 81 } })).toMatchObject({
    screenshotViewport: { x: 10, y: 20, width: 101, height: 81 },
  });
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 1 },
    "Page.captureScreenshot", expect.objectContaining({
      clip: { x: 30, y: 420, width: 101, height: 81, scale: 0.3 },
    }));
});

it.each([
  ['throw new TypeError("broken");', "TypeError", "broken"],
  ['await Promise.reject(new RangeError("async"));', "RangeError", "async"],
  ['throw "SCRIPT_TIMEOUT";', "ThrownValue", "SCRIPT_TIMEOUT"],
  ['throw null;', "ThrownValue", "null"],
  ['throw {self:null};', "ThrownValue", "Non-Error value thrown."],
])("reports bounded errors for %s", async (code, name, message) => {
  const { javascriptExpression } = await import("../src/tools/javascript-exec.js");
  const value = await runInNewContext(javascriptExpression({ tabId: 1,
    expectedOrigin: "https://fixture", allowUnsafe: true, code,
    timeoutMs: 500, maxChars: 1000 }), {
    location: { origin: "https://fixture" }, setTimeout, clearTimeout,
  });
  expect(value).toMatchObject({ ok: false, error: "SCRIPT_FAILED",
    details: { name, message, truncated: false } });
});

it("bounds thrown diagnostics and handles throwing getters explicitly", async () => {
  const { scriptErrorDetails, cdpScriptError } = await import("../src/tools/script-error.js");
  const bounded = scriptErrorDetails({ name: "n".repeat(129),
    message: "m".repeat(3000), stack: "s".repeat(5000) });
  expect([bounded.name.length, bounded.message.length, bounded.stack.length])
    .toEqual([128, 2000, 4000]);
  expect(bounded.truncated).toBe(true);
  expect(scriptErrorDetails({ get message() { throw new Error("getter"); } }))
    .toMatchObject({ extractionFailed: true,
      message: "[Unavailable: error property access failed]" });
  expect(cdpScriptError({ exception: { className: "SyntaxError",
    description: "SyntaxError: Unexpected token\n at line 1" } })).toMatchObject({
    name: "SyntaxError", message: "SyntaxError: Unexpected token",
  });
});
