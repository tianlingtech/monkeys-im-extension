import { beforeEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import {
  ComputerInputSchema, FindInputSchema, FormInputInputSchema,
  PreparedFileInputInputSchema, ReadPageInputSchema,
} from "@mie/tool-defs/schemas";

import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let tools: {
  readPage: typeof import("../src/tools/read-page.js").readPage;
  find: typeof import("../src/tools/find.js").find;
  formInput: typeof import("../src/tools/form-input.js").formInput;
  computer: typeof import("../src/tools/computer.js").computer;
  setInputFiles: typeof import("../src/tools/input-files.js").setInputFiles;
};
let valid = true;
let fileSelected = false;
let documentVersion = "first";
let issuedRef: number;
const documentNode = (children: object[] = []) => ({ nodeName: "#document", children });
const remoteFrame = (frameId: string) => ({ nodeName: "IFRAME", frameId });

beforeEach(async () => {
  vi.resetModules();
  valid = true;
  fileSelected = false;
  documentVersion = "first";
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    const id = target.targetId ?? "main";
    if (method === "Page.getFrameTree") {
      return { frameTree: {
        frame: { id, url: `http://fixture/${id}`, loaderId: `${id}-${documentVersion}` },
        ...(id === "main" ? { childFrames: [{ frame: {
          id: "local", url: "http://fixture/local", loaderId: "local-first",
        } }] } : {}),
      } };
    }
    if (method === "DOM.getDocument") {
      return { root: id === "main" ? documentNode([remoteFrame("remote"), {
        ...remoteFrame("local"), contentDocument: documentNode(),
      }]) : documentNode() };
    }
    if (method === "DOM.getFrameOwner") return { backendNodeId: 55 };
    if (method === "Page.createIsolatedWorld") return { executionContextId: 10 };
    if (method === "Accessibility.getFullAXTree") return { nodes: [{
      nodeId: "7", backendDOMNodeId: 7,
      role: { value: "button" }, name: { value: params.frameId },
    }] };
    if (method === "Runtime.evaluate") return { result: { value:
      id === "main" ? { width: 800, height: 600 } : { width: 200, height: 100 },
    } };
    if (method === "DOM.resolveNode") {
      return { object: { objectId: `object-${params.backendNodeId}` } };
    }
    if (method === "Runtime.callFunctionOn") {
      if (params.functionDeclaration.includes("observeFileInput")) {
        return { result: { objectId: "probe-object" } };
      }
      if (params.functionDeclaration.includes("this.finish()")) {
        return { result: { value: { current: { connected: true, disabled: false,
          multiple: true, directory: false, fileCount: fileSelected ? 1 : 0,
          files: fileSelected ? [{ name: "fixture.txt", size: 5,
            type: "text/plain", lastModified: 1 }] : [] },
          matched: null, connected: true, observationError: null } } };
      }
      if (params.functionDeclaration.includes("this.dispose()")) return {};
      if (params.functionDeclaration.includes("frameNodeIsValid")) {
        return { result: { value: params.arguments[0].value ? valid : false } };
      }
      if (params.functionDeclaration.includes("fileCount")) {
        const cleared = params.arguments[0].value;
        if (cleared) fileSelected = false;
        return { result: { value: { connected: true, disabled: false,
          multiple: true, directory: false, fileCount: fileSelected ? 1 : 0,
          files: fileSelected
            ? [{ name: "fixture.txt", size: 5, type: "text/plain", lastModified: 1 }]
            : [],
        } } };
      }
      return { result: { value: { matched: true } } };
    }
    if (method === "DOM.setFileInputFiles") fileSelected = true;
    if (method === "DOM.getContentQuads") return { quads: [id === "main"
      ? [100, 50, 500, 50, 500, 250, 100, 250]
      : [10, 5, 30, 5, 30, 15, 10, 15]] };
    if (method === "DOM.getBoxModel") return { model: { content: id === "main"
      ? [100, 50, 500, 50, 500, 250, 100, 250]
      : [10, 5, 30, 5, 30, 15, 10, 15] } };
    if (method === "DOM.getNodeForLocation") {
      return { backendNodeId: 7, frameId: "remote" };
    }
    if (method === "DOM.describeNode") return { node: { nodeName: "BUTTON" } };
    return {};
  });
  tools = {
    ...(await import("../src/tools/read-page.js")),
    ...(await import("../src/tools/find.js")),
    ...(await import("../src/tools/form-input.js")),
    ...(await import("../src/tools/computer.js")),
    ...(await import("../src/tools/input-files.js")),
  };
  issuedRef = refOf(await tools.find(FindInputSchema.parse({ tabId: 1,
    frameId: "remote", role: "button" })));
  mock.debugger.sendCommand.mockClear();
  mock.debugger.attach.mockClear();
  mock.debugger.detach.mockClear();
});

function calls(method: string) {
  return mock.debugger.sendCommand.mock.calls.filter((call) => call[1] === method);
}

function intercept(
  handler: (target: chrome.debugger.Debuggee, method: string,
    params: Record<string, any>) => unknown,
) {
  const previous = mock.debugger.sendCommand.getMockImplementation()!;
  mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    const result = handler(target, method, params);
    return result === undefined ? await previous(target, method, params) : result;
  });
}

function click() {
  return tools.computer(ComputerInputSchema.parse({ tabId: 1,
    action: "click", frameId: "remote", backendNodeId: issuedRef }));
}

function frameHit(connected = true, sameDocument = true, nodeWithElement = false) {
  const document = {};
  class Node {
    constructor(public ownerDocument = document, public isConnected = true) {}
  }
  class ElementPropertyNode extends Node { element = new Node(); }
  const owner = sameDocument ? document : {};
  const hit = nodeWithElement ? new ElementPropertyNode(owner, connected)
    : { element: new Node(owner, connected) };
  intercept((target, method, params) => {
    if (method === "DOM.getNodeForLocation" && target.targetId) {
      return { backendNodeId: 8, frameId: "remote" };
    }
    if (method !== "Runtime.callFunctionOn") return;
    if (params.objectId === "object-8") {
      const fn = runInNewContext(`(${params.functionDeclaration})`, { Node, document });
      return { result: { value: fn.apply(hit,
        (params.arguments ?? []).map((item: { value: unknown }) => item.value)) } };
    }
    if (params.functionDeclaration.includes("containsHit")) {
      return { result: { value: true } };
    }
  });
}

it("validates the originating element of a frame pseudo-element hit", async () => {
  frameHit();
  await expect(click()).resolves.toMatchObject({ hit: { backendNodeId: 8 } });
  expect(calls("Input.dispatchMouseEvent").map(([, , params]) => params.type))
    .toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
});

it("refuses a pseudo-element whose element is in another document", async () => {
  frameHit(true, false);
  await expect(click()).rejects.toThrow(/stale or belongs/);
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

it("refuses a pseudo-element whose originating element was detached", async () => {
  frameHit(false);
  await expect(click()).rejects.toThrow("Element is detached from its document.");
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

it("does not follow an element property on a real foreign-document node", async () => {
  frameHit(true, false, true);
  await expect(click()).rejects.toThrow(/stale or belongs/);
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

function refOf(result: Record<string, unknown>): number {
  return Number(String(result.content).match(/\[ref_(\d+)\]/)![1]);
}

it("reads selected local and remote AX documents with explicit frame identity", async () => {
  for (const frameId of ["local", "remote"]) {
    const result = await tools.readPage(ReadPageInputSchema.parse({
      tabId: 1, frameId, maxChars: 1000,
    }));
    expect(result.content).toContain(`Frame: "${frameId}"`);
    expect(result.content).toContain(`button "${frameId}" [ref_${refOf(result)}]`);
  }
  expect(calls("Accessibility.getFullAXTree").map(([target, , params]) =>
    [target, params.frameId])).toEqual([
    [{ tabId: 1 }, "local"], [{ targetId: "remote" }, "remote"],
  ]);
  expect(mock.debugger.detach).toHaveBeenCalledExactlyOnceWith({ targetId: "remote" });
});

it("keeps remote-attach limits separate from local frame-tree metadata", async () => {
  intercept((target, method) => method === "Page.getFrameTree" && target.tabId ? {
    frameTree: { frame: { id: "main", url: "http://fixture/main",
      loaderId: "main-first" },
    childFrames: Array.from({ length: 40 }, (_, index) => ({ frame: {
      id: `local-${index}`, loaderId: `local-${index}-first`,
    } })) },
  } : undefined);
  const result = await tools.find(FindInputSchema.parse({ tabId: 1,
    frameId: "main", role: "button" }));
  expect(result.content).toContain('Frame: "main"');
  expect(mock.debugger.attach).not.toHaveBeenCalled();
});

it("finds scoped semantic matches without exposing root-document references", async () => {
  const result = await tools.find(FindInputSchema.parse({ tabId: 1,
    frameId: "remote", role: "button", name: "remote", exact: true }));
  expect(result).toEqual({
    content: `Frame: "remote"\n[ref_${refOf(result)}] button "remote"`,
  });
  expect(calls("Accessibility.getFullAXTree")[0]![0])
    .toEqual({ targetId: "remote" });
});

it("rejects a frame outside the tab without connecting to the supplied id", async () => {
  await expect(tools.find(FindInputSchema.parse({ tabId: 1,
    frameId: "other-tab", query: "button" }))).rejects.toThrow(/does not belong/);
  expect(mock.debugger.attach).not.toHaveBeenCalledWith(
    { targetId: "other-tab" }, "1.3");
  expect(calls("Accessibility.getFullAXTree")).toHaveLength(0);
});

it("routes duplicate backend ids to the selected target and isolated context", async () => {
  const result = await tools.formInput(FormInputInputSchema.parse({ tabId: 1,
    frameId: "remote", backendNodeId: issuedRef, value: "updated" }));
  expect(result.content).toBe(`Frame: "remote"\nSet [ref_${issuedRef}] matched=true`);
  expect(calls("DOM.resolveNode")[0]).toEqual([
    { targetId: "remote" }, "DOM.resolveNode",
    { backendNodeId: 7, executionContextId: 10 },
  ]);
  expect(calls("Runtime.callFunctionOn").every(([target]) =>
    target.targetId === "remote")).toBe(true);
  expect(calls("Runtime.releaseObject")).toHaveLength(1);
});

it("rejects disconnected or wrong-document nodes before mutation and releases them", async () => {
  valid = false;
  await expect(tools.formInput(FormInputInputSchema.parse({ tabId: 1,
    frameId: "remote", backendNodeId: issuedRef, value: "updated" })))
    .rejects.toThrow(/stale or belongs/);
  expect(calls("DOM.scrollIntoViewIfNeeded")).toHaveLength(0);
  expect(calls("Runtime.releaseObject")).toHaveLength(1);
  expect(mock.debugger.detach).toHaveBeenCalledWith({ targetId: "remote" });
});

it("never rebinds an old scoped reference when a new document reuses a native id", async () => {
  const oldRef = issuedRef;
  documentVersion = "second";
  await expect(click()).rejects.toThrow(/reference is stale or unknown/);
  issuedRef = refOf(await tools.find(FindInputSchema.parse({ tabId: 1,
    frameId: "remote", role: "button" })));
  expect(issuedRef).not.toBe(oldRef);
  await expect(tools.formInput(FormInputInputSchema.parse({ tabId: 1,
    frameId: "remote", backendNodeId: oldRef, value: "old" })))
    .rejects.toThrow(/reference is stale or unknown/);
  await expect(click()).resolves.toMatchObject({ hit: { backendNodeId: 7 } });
  expect(calls("DOM.resolveNode").every(([, , params]) => params.backendNodeId === 7))
    .toBe(true);
});

it("requires an issued reference and ignores reference-like page text", async () => {
  intercept((_target, method) => method === "Accessibility.getFullAXTree" ? {
    nodes: [{ backendDOMNodeId: 7, role: { value: "button" },
      name: { value: "[ref_7] page content" } }],
  } : undefined);
  await tools.readPage(ReadPageInputSchema.parse({ tabId: 1,
    frameId: "remote", maxChars: 1000 }));
  mock.debugger.sendCommand.mockClear();
  await expect(tools.computer(ComputerInputSchema.parse({ tabId: 1,
    action: "click", frameId: "remote", backendNodeId: 7 })))
    .rejects.toThrow(/reference is stale or unknown/);
  expect(calls("DOM.resolveNode")).toHaveLength(0);
});

it("does not return or register a scoped read that crosses navigation", async () => {
  intercept((_target, method) => {
    if (method === "Accessibility.getFullAXTree") documentVersion = "second";
  });
  await expect(tools.find(FindInputSchema.parse({ tabId: 1,
    frameId: "remote", role: "button" }))).rejects.toThrow(/document changed/);
  await expect(click()).rejects.toThrow(/reference is stale or unknown/);
});

it("clears scoped references when the tab is removed", async () => {
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  await expect(click()).rejects.toThrow(/reference is stale or unknown/);
  expect(calls("DOM.resolveNode")).toHaveLength(0);
});

it("does not record a reference clipped out of the page-text budget", async () => {
  intercept((_target, method) => method === "Accessibility.getFullAXTree" ? {
    nodes: [{ backendDOMNodeId: 8, role: { value: "button" },
      name: { value: "x".repeat(2000) } }],
  } : undefined);
  const result = await tools.readPage(ReadPageInputSchema.parse({ tabId: 1,
    frameId: "remote", maxChars: 1000 }));
  expect(String(result.content)).not.toMatch(/\[ref_\d+\]/);
  await expect(tools.formInput(FormInputInputSchema.parse({ tabId: 1,
    frameId: "remote", backendNodeId: issuedRef + 1, value: "clipped" })))
    .rejects.toThrow(/reference is stale or unknown/);
});

it("selects and clears a file input on its owning target", async () => {
  const input = { tabId: 1, frameId: "remote", backendNodeId: issuedRef };
  const selected = await tools.setInputFiles(PreparedFileInputInputSchema.parse({
    ...input, files: ["/fixture.txt"],
    verifiedFiles: [{ name: "fixture.txt", size: 5 }],
  }));
  expect(JSON.parse(String(selected.content))).toMatchObject({
    frameId: "remote", backendNodeId: issuedRef, cleared: false,
  });
  expect(calls("DOM.setFileInputFiles")[0]![0]).toEqual({ targetId: "remote" });
  const cleared = await tools.setInputFiles(PreparedFileInputInputSchema.parse({
    ...input, files: [], verifiedFiles: [],
  }));
  expect(JSON.parse(String(cleared.content))).toMatchObject({
    frameId: "remote", files: [], cleared: true,
  });
});

it("skips content fragments clipped outside the selected frame", async () => {
  intercept((target, method, params) => {
    if (method === "DOM.getContentQuads") return { quads: [
      [10, 1, 30, 1, 30, 3, 10, 3],
      [10, 5, 30, 5, 30, 15, 10, 15],
    ] };
    if (method === "DOM.getNodeForLocation" && target.targetId
      && params.y === 2) return { backendNodeId: 99, frameId: "other" };
  });
  expect(await click()).toMatchObject({ x: 140, y: 70,
    hit: { backendNodeId: 7, obscured: false } });
  expect(calls("DOM.getNodeForLocation").some(([, , params]) => params.y === 2))
    .toBe(true);
});

it("does not hide CDP failures while choosing frame content fragments", async () => {
  intercept((_target, method) => {
    if (method === "DOM.getNodeForLocation") throw new Error("Synthetic CDP failure");
  });
  await expect(click()).rejects.toThrow("Synthetic CDP failure");
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

it("maps iframe content coordinates and dispatches trusted-input commands at the root", async () => {
  expect(await click()).toMatchObject({ x: 140, y: 70, frameId: "remote",
    hit: { backendNodeId: 7, frameId: "remote", obscured: false } });
  expect(calls("Input.dispatchMouseEvent")).toEqual([
    [{ tabId: 1 }, "Input.dispatchMouseEvent", { type: "mouseMoved", x: 140, y: 70 }],
    [{ tabId: 1 }, "Input.dispatchMouseEvent", {
      type: "mousePressed", x: 140, y: 70, button: "left", buttons: 1, clickCount: 1 }],
    [{ tabId: 1 }, "Input.dispatchMouseEvent", {
      type: "mouseReleased", x: 140, y: 70, button: "left", buttons: 0, clickCount: 1 }],
  ]);
});

it("maps nested remote frames from the leaf through each actual owner", async () => {
  intercept((target, method, params) => {
    if (method === "DOM.getDocument" && target.targetId === "remote") {
      return { root: documentNode([remoteFrame("nested")]) };
    }
    if (method === "DOM.getFrameOwner" && target.targetId === "remote") {
      return { backendNodeId: 66 };
    }
    if (method === "DOM.getBoxModel" && params.backendNodeId === 66) {
      return { model: { content: [20, 10, 120, 10, 120, 60, 20, 60] } };
    }
    if (method === "DOM.getNodeForLocation") {
      return { backendNodeId: target.targetId === "nested" ? 7
        : target.targetId === "remote" ? 66 : 55,
      frameId: target.targetId ?? "main" };
    }
  });
  const nestedRef = refOf(await tools.find(FindInputSchema.parse({ tabId: 1,
    frameId: "nested", role: "button" })));
  mock.debugger.detach.mockClear();
  const result = await tools.computer(ComputerInputSchema.parse({ tabId: 1,
    action: "click", frameId: "nested", backendNodeId: nestedRef }));
  expect(result).toMatchObject({ x: 160, y: 80, frameId: "nested" });
  expect(mock.debugger.detach.mock.calls).toEqual([
    [{ targetId: "nested" }], [{ targetId: "remote" }],
  ]);
});

it("uses document coordinates for hit testing and viewport coordinates for input", async () => {
  intercept((target, method) => method === "Runtime.evaluate"
    ? { result: { value: target.tabId
      ? { width: 800, height: 600, scrollX: 50, scrollY: 200 }
      : { width: 200, height: 100, scrollX: 20, scrollY: 100 } } }
    : undefined);
  await click();
  const hits = calls("DOM.getNodeForLocation");
  expect(hits.find(([target]) => target.targetId)?.[2])
    .toMatchObject({ x: 40, y: 110 });
  expect(hits.find(([target]) => target.tabId)?.[2])
    .toMatchObject({ x: 190, y: 270 });
  expect(calls("Input.dispatchMouseEvent")[0]![2]).toMatchObject({ x: 140, y: 70 });
});

it("blocks an overlay in a parent document before dispatching mouse input", async () => {
  intercept((target, method) => method === "DOM.getNodeForLocation" && target.tabId
    ? { backendNodeId: 99, frameId: "main" } : undefined);
  await expect(click()).rejects.toThrow(/obscured/);
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

it("blocks a hit in a different child document", async () => {
  intercept((target, method) => method === "DOM.getNodeForLocation" && target.targetId
    ? { backendNodeId: 7, frameId: "other-frame" } : undefined);
  await expect(click()).rejects.toThrow(/obscured/);
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

it("revalidates after hover so navigation cannot press the old location", async () => {
  intercept((_target, method, params) => {
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved") {
      valid = false;
    }
  });
  await expect(click()).rejects.toThrow(/stale or belongs/);
  expect(calls("Input.dispatchMouseEvent").map(([, , params]) => params.type))
    .toEqual(["mouseMoved"]);
});

it("allows a completed click to navigate and clean up its destroyed context", async () => {
  intercept((_target, method, params) => {
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseReleased") {
      documentVersion = "second";
    }
    if (method === "Runtime.releaseObject" && documentVersion === "second") {
      throw new Error("Cannot find context with specified id");
    }
  });
  await expect(click()).resolves.toMatchObject({ x: 140, y: 70 });
  await expect(click()).rejects.toThrow(/reference is stale or unknown/);
});

it("refuses a target that moved in response to mouse movement", async () => {
  let moved = false;
  intercept((target, method, params) => {
    if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved") {
      moved = true;
    }
    if (method === "DOM.getContentQuads" && target.targetId && moved) {
      return { quads: [[20, 5, 40, 5, 40, 15, 20, 15]] };
    }
  });
  await expect(click()).rejects.toThrow(/moved after mouse movement/);
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(1);
});

it("reports cleanup failure alongside an action failure", async () => {
  valid = false;
  mock.debugger.detach.mockRejectedValue(new Error("Detach failed."));
  await expect(click()).rejects.toThrow(/Frame target cleanup failed/);
});

it("refuses ownership changes before a node action", async () => {
  let ownerReads = 0;
  intercept((_target, method) => method === "DOM.getFrameOwner"
    ? { backendNodeId: ++ownerReads === 1 ? 55 : 56 } : undefined);
  await expect(click()).rejects.toThrow(/ownership changed/);
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

it("does not detach a target when its private attach failed", async () => {
  const attach = mock.debugger.attach.getMockImplementation()!;
  mock.debugger.attach.mockImplementation(async (target) => {
    if (target.targetId) throw new Error("Already attached by another client.");
    await attach(target);
  });
  await expect(click()).rejects.toThrow(/Already attached/);
  expect(mock.debugger.detach).not.toHaveBeenCalled();
});

it("fails closed after root debugger detaches during remote selection", async () => {
  intercept((_target, method) => {
    if (method === "Page.createIsolatedWorld") {
      mock.debugger.getTargets.mockResolvedValue([]);
    }
  });
  await expect(click()).rejects.toThrow(/Debugger detached/);
  expect(calls("DOM.resolveNode")).toHaveLength(0);
  expect(mock.debugger.detach).toHaveBeenCalledWith({ targetId: "remote" });
});

it("maps rotation and perspective while rejecting collapsed and clipped surfaces", async () => {
  const { mapFramePoint } = await import("../src/tools/frame-click.js");
  expect(mapFramePoint({ x: 25, y: 25 },
    [100, 0, 100, 100, 0, 100, 0, 0], 100, 100)).toEqual({ x: 75, y: 25 });
  const perspective = [0, 0, 200, 0, 150, 100, 50, 100];
  expect(mapFramePoint({ x: 50, y: 50 }, perspective, 100, 100))
    .toEqual({ x: 100, y: 200 / 3 });
  expect(() => mapFramePoint({ x: 1, y: 1 }, Array(8).fill(0), 100, 100))
    .toThrow(/obscured/);
  expect(() => mapFramePoint({ x: 100, y: 10 }, perspective, 100, 100))
    .toThrow(/obscured/);
});

it("distinguishes a detached node from a node owned by another frame", async () => {
  valid = false;
  intercept((_target, method, params) => {
    if (method === "Runtime.callFunctionOn"
      && params.functionDeclaration.includes("frameNodeIsValid")
      && params.arguments[0].value === false) {
      return { result: { value: true } };
    }
  });
  await expect(click()).rejects.toThrow("Element is detached from its document.");
  expect(calls("Input.dispatchMouseEvent")).toHaveLength(0);
});

it("types through nested focused OOPIFs without reacquiring a held target lock", async () => {
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 1, groupId: 4 }]);
  intercept((target, method, params) => {
    if (method === "DOM.getDocument" && target.targetId === "remote") {
      return { root: documentNode([remoteFrame("nested")]) };
    }
    if (method === "Runtime.evaluate" && params.expression.includes("activeElement")) {
      return { result: { objectId: `focus-${target.targetId ?? "main"}` } };
    }
    if (method === "DOM.describeNode") {
      return { node: target.targetId === "nested" ? { nodeName: "TEXTAREA" }
        : { nodeName: "IFRAME", frameId: target.targetId === "remote"
          ? "nested" : "remote" } };
    }
    if (method === "Runtime.callFunctionOn"
      && params.functionDeclaration.includes("prepareTextFocus")) {
      return { result: { value: { tag: "textarea" } } };
    }
  });
  const result = await tools.computer(ComputerInputSchema.parse({ tabId: 1,
    action: "type", text: "nested input" }));
  expect(result).toEqual({ inserted: 12, target: { tag: "textarea" } });
  expect(calls("Input.insertText")).toEqual([
    [{ targetId: "nested" }, "Input.insertText", { text: "nested input" }],
  ]);
  expect(mock.debugger.detach).toHaveBeenCalledWith({ targetId: "remote" });
  expect(mock.debugger.detach).toHaveBeenCalledWith({ targetId: "nested" });
}, 1000);
