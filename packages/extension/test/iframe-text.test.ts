import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

let chromeMock: ReturnType<typeof createChromeMock>;
let getPageText: typeof import("../src/tools/get-page-text.js").getPageText;
const ids = ["main", "same", "nested", "cross"];
const url = (id: string) => `http://fixture/${id}`;
const documentNode = (children: object[] = []) => ({
  nodeName: "#document", children,
});
const frame = (id: string, children?: object[]) => ({
  nodeName: "IFRAME", frameId: id, attributes: ["src", url(id)],
  ...(children ? { contentDocument: { ...documentNode(children), documentURL: url(id) } }
    : {}),
});

beforeEach(async () => {
  vi.resetModules();
  chromeMock = createChromeMock();
  chromeMock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    const root = target.targetId ?? "main";
    if (method === "Page.getFrameTree") {
      return { frameTree: { frame: { id: root, url: url(root) } } };
    }
    if (method === "DOM.getDocument") {
      return { root: root === "main"
        ? documentNode([frame("same", [frame("nested", [])]), frame("cross")])
        : documentNode() };
    }
    if (method === "Page.createIsolatedWorld") {
      return { executionContextId: ids.indexOf(params.frameId) + 1 };
    }
    if (method === "Runtime.evaluate") {
      const id = ids[(params.contextId ?? 1) - 1]!;
      return { result: { value: {
        title: id, url: url(id), sourceTag: "article", text: `${id}-body`,
      } } };
    }
    return {};
  });
  vi.stubGlobal("chrome", chromeMock);
  ({ getPageText } = await import("../src/tools/get-page-text.js"));
});

async function read(maxChars = 5000) {
  const result = await getPageText({ tabId: 1, maxChars, includeFrames: true });
  return JSON.parse(String(result.content));
}

it("reads nested local and cross-process frame text with exact parent identity", async () => {
  const result = await read();
  expect(result.frames.map((item: { frameId: string }) => item.frameId)).toEqual(ids);
  expect(result.frames.map((item: { parentFrameId: string | null }) =>
    item.parentFrameId)).toEqual([null, "main", "same", "main"]);
  expect(result.frames.map((item: { text: string }) => item.text))
    .toEqual(ids.map((id) => `${id}-body`));
  expect(chromeMock.debugger.attach).toHaveBeenCalledWith({ targetId: "cross" }, "1.3");
  expect(chromeMock.debugger.detach).toHaveBeenCalledWith({ targetId: "cross" });
  expect(chromeMock.debugger.sendCommand.mock.calls
    .filter((args) => args[1] === "Target.setAutoAttach")).toHaveLength(0);
});

it("keeps default main-frame output unchanged", async () => {
  expect(await getPageText({ tabId: 1, maxChars: 1000, includeFrames: false }))
    .toEqual({ content: "Title: main\nURL: http://fixture/main\nSource: article\n\nmain-body" });
  expect(chromeMock.debugger.sendCommand.mock.calls
    .some((args) => args[1] === "DOM.getDocument")).toBe(false);
});

it("preserves successful frames when a local context or remote attach fails", async () => {
  const command = chromeMock.debugger.sendCommand.getMockImplementation()!;
  chromeMock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    if (method === "Page.createIsolatedWorld" && params.frameId === "same") {
      throw new Error("Frame context disappeared.");
    }
    return await command(target, method, params);
  });
  const attach = chromeMock.debugger.attach.getMockImplementation()!;
  chromeMock.debugger.attach.mockImplementation(async (target) => {
    if (target.targetId) throw new Error("Target is already owned.");
    return await attach(target);
  });
  const result = await read();
  expect(result.frames[0].text).toBe("main-body");
  expect(result.frames[1].error).toContain("context disappeared");
  expect(result.frames[2].text).toBe("nested-body");
  expect(result.frames[3].error).toContain("already owned");
  expect(chromeMock.debugger.detach).not.toHaveBeenCalled();
});

it("shares output budget fairly and limits the serialized result", async () => {
  const command = chromeMock.debugger.sendCommand.getMockImplementation()!;
  chromeMock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    if (method === "Runtime.evaluate" && params.contextId === 1) {
      return { result: { value: {
        title: "main", url: url("main"), sourceTag: "article",
        text: "\t".repeat(20_000),
      } } };
    }
    return await command(target, method, params);
  });
  const result = await read(1000);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(1000);
  expect(result.truncated).toBe(true);
  expect(result.frames[0].text.length).toBeGreaterThan(0);
  expect(result.frames.find((item: { frameId: string }) => item.frameId === "cross")
    .text).toBe("cross-body");
});

it("caps frame count and reports discovery omissions", async () => {
  const command = chromeMock.debugger.sendCommand.getMockImplementation()!;
  chromeMock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    if (method === "DOM.getDocument") {
      return { root: documentNode(Array.from({ length: 35 }, (_, index) =>
        frame(`frame-${index}`, []))) };
    }
    if (method === "Page.createIsolatedWorld") return { executionContextId: 1 };
    return await command(target, method, params);
  });
  const result = await read(20_000);
  expect(result.frames).toHaveLength(32);
  expect(result.omitted).toBe(4);
  expect(result.truncated).toBe(true);
});

it("serializes concurrent readers of the same remote target", async () => {
  const command = chromeMock.debugger.sendCommand.getMockImplementation()!;
  let release!: () => void;
  let delayed = false;
  chromeMock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    if (target.targetId === "cross" && method === "Runtime.evaluate" && !delayed) {
      delayed = true;
      await new Promise<void>((resolve) => { release = resolve; });
    }
    return await command(target, method, params);
  });
  const first = read();
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  const second = read();
  await new Promise((resolve) => setImmediate(resolve));
  const remoteAttaches = () => chromeMock.debugger.attach.mock.calls
    .filter(([target]) => target.targetId === "cross");
  expect(remoteAttaches()).toHaveLength(1);
  expect(chromeMock.debugger.detach).not.toHaveBeenCalled();
  release();
  const results = await Promise.all([first, second]);
  expect(results.every((result) => result.frames[3].text === "cross-body")).toBe(true);
  expect(remoteAttaches()).toHaveLength(2);
  expect(chromeMock.debugger.detach).toHaveBeenCalledTimes(2);
});

it("reports target cleanup failure without hiding already read content", async () => {
  chromeMock.debugger.detach.mockRejectedValue(new Error("Detach denied."));
  const result = await read();
  expect(result.frames[3].error).toContain("cleanup failed");
  expect(result.frames[3].error).toContain("Detach denied");
  expect(result.frames[3].text).toBe("cross-body");
});

it("reports an invalid root DOM as a tool error", async () => {
  const command = chromeMock.debugger.sendCommand.getMockImplementation()!;
  chromeMock.debugger.sendCommand.mockImplementation(async (target, method, params) =>
    method === "DOM.getDocument" ? { root: null } : command(target, method, params));
  await expect(read()).rejects.toMatchObject({ code: "TOOL_ERROR" });
});

it("bounds traversal and refuses metadata that cannot fit", async () => {
  const { discoverFrames } = await import("../src/tools/frame-discovery.js");
  const description = { frameId: "main", parentFrameId: null,
    url: url("main"), remote: false };
  const discovery = discoverFrames(documentNode(Array.from({ length: 30 }, () =>
    ({ nodeName: "DIV" }))), description, 5);
  expect(discovery.visited).toBe(5);
  expect(discovery.truncated).toBe(true);
  const { renderFrames } = await import("../src/tools/frame-text-output.js");
  expect(() => renderFrames([{ frameId: "main", parentFrameId: null,
    title: "x".repeat(1500), url: url("main"), sourceTag: "article",
    text: "text", truncated: false }], 0, false, 1000)).toThrow(/metadata exceeds/);
});
