import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ command: vi.fn(), send: vi.fn(),
  assert: vi.fn(), release: vi.fn(), scopes: vi.fn(), activity: vi.fn() }));
vi.mock("../src/debugger.js", () => ({ debuggerManager: mocks }));
vi.mock("../src/tools/visual-feedback.js", () => ({ showActivity: mocks.activity }));
vi.mock("../src/tools/frame-scope.js", () => ({ assertFrameNode: mocks.assert,
  releaseFrameNode: mocks.release }));
vi.mock("../src/tools/element-inspection.js", () => ({
  evaluationValue: (raw: { result: { value: unknown } }) => raw.result.value,
  withPageScope: mocks.scopes,
  withElement: async (input: object, work: (...args: unknown[]) => unknown) =>
    await work({ tabId: 1, frameId: "remote", target: { targetId: "remote" } }, "ref"),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.scopes.mockImplementation(async (tabId, frameId, work) => await work({
    tabId, frameId: frameId ?? "main", contextId: frameId === "remote" ? 2 : 1,
    target: frameId === "remote" ? { targetId: "remote" } : { tabId },
  }));
  mocks.command.mockImplementation(async (_target, method, params) => {
    if (method === "Runtime.evaluate") return { result: { objectId: "active" } };
    if (method === "DOM.describeNode") return { node: { nodeName: "TEXTAREA" } };
    if (method === "Runtime.callFunctionOn") return { result: { value: { tag: "textarea" } } };
    return {};
  });
});

it.each(["local", "remote"])("follows focused %s frame before inserting", async (frame) => {
  let descriptions = 0;
  const original = mocks.command.getMockImplementation()!;
  mocks.command.mockImplementation(async (...args) => {
    if (args[1] === "DOM.describeNode" && descriptions++ === 0) {
      return { node: { nodeName: "IFRAME", frameId: frame } };
    }
    return await original(...args);
  });
  const { typeText } = await import("../src/tools/type-text.js");
  expect(await typeText({ tabId: 1, text: "abc" })).toEqual({
    inserted: 3, target: { tag: "textarea" } });
  const insertions = mocks.command.mock.calls.filter((call) => call[1] === "Input.insertText");
  expect(insertions).toEqual([[frame === "remote" ? { targetId: "remote" } : { tabId: 1 },
    "Input.insertText", { text: "abc" }]]);
  expect(mocks.release).toHaveBeenCalledTimes(2);
});

it("rejects invalid focus without insertion and still releases the active node", async () => {
  const original = mocks.command.getMockImplementation()!;
  mocks.command.mockImplementation(async (...args) => args[1] === "Runtime.callFunctionOn"
    ? { result: { value: { error: "Text target is not editable." } } }
    : await original(...args));
  const { typeText } = await import("../src/tools/type-text.js");
  await expect(typeText({ tabId: 1, text: "abc" })).rejects.toThrow("not editable");
  expect(mocks.command.mock.calls.some((call) => call[1] === "Input.insertText")).toBe(false);
  expect(mocks.release).toHaveBeenCalled();
});

it("uses the explicitly resolved frame target and focuses before insertion", async () => {
  const { typeText } = await import("../src/tools/type-text.js");
  await typeText({ tabId: 1, backendNodeId: 99, frameId: "remote", text: "abc" });
  expect(mocks.command.mock.calls[0]).toMatchObject([
    { targetId: "remote" }, "Runtime.callFunctionOn", { arguments: [{ value: true }] },
  ]);
  expect(mocks.command.mock.calls[1]).toEqual([
    { targetId: "remote" }, "Input.insertText", { text: "abc" },
  ]);
});


it("waits for delayed focus before sending text exactly once", async () => {
  let checks = 0;
  const original = mocks.command.getMockImplementation()!;
  mocks.command.mockImplementation(async (...args) => {
    if (args[1] === "Runtime.callFunctionOn" && ++checks < 3) {
      return { result: { value: { error: "No editable element has focus." } } };
    }
    return await original(...args);
  });
  const { typeText } = await import("../src/tools/type-text.js");
  await typeText({ tabId: 1, text: "once" });
  expect(checks).toBe(3);
  expect(mocks.command.mock.calls.filter(call => call[1] === "Input.insertText"))
    .toEqual([[{ tabId: 1 }, "Input.insertText", { text: "once" }]]);
});

it("never retries insertion or cleanup errors after sending text", async () => {
  const original = mocks.command.getMockImplementation()!;
  mocks.command.mockImplementation(async (...args) => {
    if (args[1] === "Input.insertText") throw new Error("Input outcome unknown.");
    return await original(...args);
  });
  const { typeText } = await import("../src/tools/type-text.js");
  await expect(typeText({ tabId: 1, text: "once" })).rejects
    .toThrow("Input outcome unknown.");
  expect(mocks.command.mock.calls.filter(call => call[1] === "Input.insertText"))
    .toHaveLength(1);
});

it("reports the main-frame element that received unreferenced text", async () => {
  const original = mocks.command.getMockImplementation()!;
  mocks.command.mockImplementation(async (...args) => {
    if (args[1] === "DOM.describeNode") {
      return { node: { nodeName: "TEXTAREA", backendNodeId: 42 } };
    }
    if (args[1] === "Runtime.callFunctionOn") {
      return { result: { value: { tag: "textarea", label: "Message" } } };
    }
    return await original(...args);
  });
  const { typeText } = await import("../src/tools/type-text.js");
  expect(await typeText({ tabId: 1, text: "abc" })).toEqual({
    inserted: 3, target: { tag: "textarea", label: "Message", ref: 42 } });
});
