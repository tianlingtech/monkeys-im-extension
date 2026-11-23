import { beforeEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { createChromeMock } from "./chrome-mock.js";
import { NetworkActivity } from "../src/observation/network-activity.js";
import { parseBinaryResponseBody } from "../src/observation/binary-response-body.js";

beforeEach(() => { vi.resetModules(); vi.stubGlobal("chrome", createChromeMock()); });

it("executes async page code and bounds failures and output", async () => {
  const { javascriptExpression } = await import("../src/tools/javascript-exec.js");
  const input = { tabId: 1, expectedOrigin: "https://example.test", allowUnsafe: true as const,
    code: "return await Promise.resolve({ok: 42});", timeoutMs: 20, maxChars: 30 };
  const run = (patch = {}) => runInNewContext(javascriptExpression({ ...input, ...patch }),
    { location: { origin: input.expectedOrigin }, setTimeout, clearTimeout });
  expect(await run()).toMatchObject({ ok: true, json: '{"ok":42}' });
  expect(await run({ code: "return new Promise(() => {});" }))
    .toMatchObject({ ok: false, error: "SCRIPT_TIMEOUT" });
  expect(await run({ code: 'throw new Error("private detail");' }))
    .toMatchObject({ ok: false, error: "SCRIPT_FAILED" });
  expect(await run({ code: 'return "x".repeat(31);' }))
    .toMatchObject({ ok: false, error: "OUTPUT_TOO_LARGE" });
  expect(await run({ expectedOrigin: "https://other.test" }))
    .toMatchObject({ ok: false, error: "ORIGIN_MISMATCH" });
});

it("scopes AX descendants and ranks near text by tree distance", async () => {
  const { matchingNodes } = await import("../src/tools/ax-matching.js");
  const node = (id: string, parentId: string | undefined, role: string, name: string) => ({
    nodeId: id, parentId, backendDOMNodeId: Number(id),
    role: { value: role }, name: { value: name },
  });
  const tree = [node("1", undefined, "document", "Fixture"),
    node("2", "1", "row", ""), node("3", "2", "text", "First item"),
    node("4", "2", "button", "Actions"), node("5", "1", "row", ""),
    node("6", "5", "text", "Target item"), node("7", "5", "button", "Actions")];
  expect(matchingNodes({ role: "button", within: 5 }, tree).map((n) => n.nodeId))
    .toEqual(["7"]);
  expect(matchingNodes({ role: "button", near: "target item" }, tree)
    .map((n) => n.nodeId)).toEqual(["7", "4"]);
  expect(matchingNodes({ role: "row", within: 5 }, tree)).toEqual([]);
  expect(() => matchingNodes({ role: "button", within: 999 }, tree)).toThrow("Parent ref");
});

it("tracks network idle independently of summary buffer capacity", () => {
  vi.useFakeTimers();
  try {
    const activity = new NetworkActivity();
    activity.collect("Network.requestWillBeSent", { requestId: "r",
      request: { url: "https://example.test/data" } });
    vi.advanceTimersByTime(1000);
    expect(activity.snapshot()).toEqual({ inflight: 1, idleForMs: 0 });
    activity.collect("Network.loadingFinished", { requestId: "r" });
    vi.advanceTimersByTime(500);
    expect(activity.snapshot()).toEqual({ inflight: 0, idleForMs: 500 });
  } finally { vi.useRealTimers(); }
});

it("hashes complete decoded binary bytes and refuses oversized bodies", async () => {
  const bytes = Buffer.from([0, 255, 13, 10, 137, 80, 78, 71]);
  expect(await parseBinaryResponseBody({ body: bytes.toString("base64"),
    base64Encoded: true }, 4)).toMatchObject({
    byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
    prefixHex: "00ff0d0a", prefixBytes: 4, truncated: false,
  });
  await expect(parseBinaryResponseBody({ body: "!bad", base64Encoded: true }))
    .rejects.toThrow("encoding");
  await expect(parseBinaryResponseBody({ body: "a".repeat(1024 * 1024 + 1),
    base64Encoded: false })).rejects.toThrow("1 MiB");
});

it("releases the mouse even when a drag movement fails", async () => {
  const mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved"
      && params.buttons === 1) throw new Error("Movement failed.");
    return {};
  });
  const { dispatchDrag } = await import("../src/tools/mouse-gestures.js");
  await expect(dispatchDrag(1, { x: 1, y: 1 }, { x: 50, y: 50 })).rejects
    .toThrow("Movement failed.");
  expect(mock.debugger.sendCommand.mock.calls.at(-1)?.[2]).toMatchObject({
    type: "mouseReleased", buttons: 0,
  });
});

it("closes only this session's managed tabs, preserving unknown owners", async () => {
  const mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  const sessionId = "b2e83fcb-4878-4c63-9aee-871f7fa56703";
  const other = "533a2789-54e6-4d60-8b58-c08b26c361d3";
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([
    { id: 1, windowId: 1 }, { id: 2, windowId: 1 }, { id: 3, windowId: 1 },
  ]);
  const { setTabOwner } = await import("../src/tools/tab-ownership.js");
  await setTabOwner(1, sessionId); await setTabOwner(2, other);
  const { tabsContext, tabsClose } = await import("../src/tools/tabs.js");
  expect(await tabsContext({ sessionId, mineOnly: true })).toMatchObject({
    tabs: [{ tabId: 1, ownerSessionId: sessionId }],
  });
  expect(await tabsClose({ sessionId, mineOnly: true })).toEqual({ closedTabIds: [1] });
  expect(mock.tabs.remove).toHaveBeenCalledExactlyOnceWith([1]);
});

it("keeps static text comparisons separate from parent text and redaction", async () => {
  class ElementStub {}
  vi.stubGlobal("Element", ElementStub);
  const { inspectSemanticNode } = await import("../src/tools/semantic-inspection.js");
  const parent = new ElementStub();
  const text = { parentElement: parent, textContent: "Plain ready text" };
  const inspect = vi.fn(() => ({ text: "Parent and Plain ready text", sensitive: false,
    contentMatched: false, visible: true }));
  const input = { state: "text", expected: "Plain ready text", match: "equals" };
  expect(inspectSemanticNode.call(text as any, input, inspect as any)).toMatchObject({
    text: "Plain ready text", visible: true, contentMatched: true,
  });
  inspect.mockReturnValue({ text: "[REDACTED]", sensitive: true,
    contentMatched: false, visible: true });
  expect(inspectSemanticNode.call(text as any, input, inspect as any)).toMatchObject({
    text: "[REDACTED]", contentMatched: false,
  });
});
