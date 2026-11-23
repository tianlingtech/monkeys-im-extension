import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let setInputFiles: typeof import("../src/tools/input-files.js").setInputFiles;
let selected: Array<{ name: string; size: number; type: string; lastModified: number }>;
let flags: { connected: boolean; disabled: boolean; directory: boolean; multiple: boolean };
const file = { name: "a.txt", size: 7, type: "text/plain", lastModified: 1 };
const input = { tabId: 1, backendNodeId: 2, files: ["/tmp/a.txt"],
  verifiedFiles: [{ name: "a.txt", size: 7 }] };

beforeEach(async () => {
  vi.resetModules();
  selected = [];
  flags = { connected: true, disabled: false, directory: false, multiple: false };
  mock = createChromeMock();
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    if (method === "Page.getFrameTree") {
      return { frameTree: { frame: { id: "main", url: "http://fixture" } } };
    }
    if (method === "Page.createIsolatedWorld") return { executionContextId: 3 };
    if (method === "DOM.resolveNode") return { object: { objectId: "input-object" } };
    if (method === "DOM.setFileInputFiles") selected = [file];
    if (method === "Runtime.callFunctionOn") {
      if (params.functionDeclaration.includes("observeFileInput")) {
        return { result: { objectId: "probe-object" } };
      }
      if (params.functionDeclaration.includes("this.finish()")) {
        return { result: { value: { current: { ...flags,
          fileCount: selected.length, files: selected.slice(0, 10) },
          matched: null, connected: flags.connected, observationError: null } } };
      }
      if (params.functionDeclaration.includes("this.dispose()")) return {};
      if (params.arguments[0].value) selected = [];
      return { result: { value: { ...flags, fileCount: selected.length,
        files: selected.slice(0, 10) } } };
    }
    return {};
  });
  vi.stubGlobal("chrome", mock);
  ({ setInputFiles } = await import("../src/tools/input-files.js"));
});

it("sets a hidden file input through its resolved object and verifies metadata", async () => {
  const result = await setInputFiles(input);
  expect(JSON.parse(String(result.content))).toEqual({
    backendNodeId: 2, files: [file], cleared: false,
    verification: "current-state", inputState: "retained",
  });
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 1 },
    "DOM.setFileInputFiles", { objectId: "input-object", files: ["/tmp/a.txt"] });
  expect(mock.debugger.sendCommand).toHaveBeenLastCalledWith({ tabId: 1 },
    "Runtime.releaseObject", { objectId: "input-object" });
  expect(mock.debugger.sendCommand.mock.calls
    .some((args) => args[1] === "DOM.scrollIntoViewIfNeeded")).toBe(false);
});

it.each(["disabled", "directory"])("rejects %s before changing files", async (flag) => {
  flags = { ...flags, [flag]: true };
  await expect(setInputFiles(input)).rejects.toMatchObject({ code: "TOOL_ERROR" });
  expect(mock.debugger.sendCommand.mock.calls
    .some((args) => args[1] === "DOM.setFileInputFiles")).toBe(false);
  expect(selected).toEqual([]);
});

it("rejects multiple files on a single control", async () => {
  await expect(setInputFiles({ ...input, files: ["/tmp/a.txt", "/tmp/a.txt"],
    verifiedFiles: [input.verifiedFiles[0]!, input.verifiedFiles[0]!] }))
    .rejects.toThrow(/cannot accept multiple/);
  expect(selected).toEqual([]);
});

it("clears even when more than ten files were previously selected", async () => {
  selected = Array.from({ length: 20 }, () => file);
  flags.multiple = true;
  const result = await setInputFiles({ ...input, files: [], verifiedFiles: [] });
  expect(JSON.parse(String(result.content))).toMatchObject({ files: [], cleared: true });
  expect(mock.debugger.sendCommand.mock.calls
    .some((args) => args[1] === "DOM.setFileInputFiles")).toBe(false);
  expect(mock.debugger.sendCommand.mock.calls
    .filter((args) => args[1] === "Runtime.callFunctionOn")
    .at(-1)?.[2]?.arguments[0].value).toBe(true);
});

it("rejects changed file sizes or page-rejected selection without retrying", async () => {
  await expect(setInputFiles({ ...input, verifiedFiles: [{ name: "a.txt", size: 8 }] }))
    .rejects.toThrow(/did not match/);
  expect(mock.debugger.sendCommand.mock.calls
    .filter((args) => args[1] === "DOM.setFileInputFiles")).toHaveLength(1);
});

it("retains evaluation and cleanup failures", async () => {
  const command = mock.debugger.sendCommand.getMockImplementation()!;
  mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    if (method === "Runtime.callFunctionOn") {
      return { exceptionDetails: { text: "Controlled evaluation error." } };
    }
    if (method === "Runtime.releaseObject") throw new Error("Controlled cleanup error.");
    return await command(target, method, params);
  });
  await expect(setInputFiles(input)).rejects.toThrow(/evaluation error.*cleanup error/);
});

it("requires verified metadata at the extension tool boundary", async () => {
  const { TOOL_HANDLERS } = await import("../src/tools/index.js");
  await expect(TOOL_HANDLERS.get("set_input_files")!({
    tabId: 1, backendNodeId: 2, files: ["/tmp/a.txt"],
  }, {})).rejects.toThrow(/verifiedFiles/);
  expect(mock.debugger.attach).not.toHaveBeenCalled();
});

it.each(["cleared", "removed", "changed"])(
  "confirms event delivery when the page leaves the input %s", async (state) => {
    const command = mock.debugger.sendCommand.getMockImplementation()!;
    mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
      if (method === "Runtime.callFunctionOn"
        && params.functionDeclaration.includes("this.finish()")) {
        return { result: { value: {
          connected: state !== "removed", observationError: null,
          matched: { ...flags, fileCount: 1, files: [file] },
          current: { ...flags, connected: state !== "removed",
            fileCount: state === "changed" ? 1 : 0,
            files: state === "changed" ? [{ ...file, name: "replacement.txt" }] : [] },
        } } };
      }
      return await command(target, method, params);
    });
    const result = JSON.parse(String((await setInputFiles(input)).content));
    expect(result).toMatchObject({ files: [file], cleared: false,
      verification: "trusted-event", inputState: state });
    expect(mock.debugger.sendCommand.mock.calls.filter(call =>
      call[1] === "DOM.setFileInputFiles")).toHaveLength(1);
    expect(mock.debugger.sendCommand).toHaveBeenCalledWith({ tabId: 1 },
      "Runtime.releaseObject", { objectId: "probe-object" });
  },
);

it("does not treat empty state without evidence as success or repeat selection", async () => {
  const command = mock.debugger.sendCommand.getMockImplementation()!;
  mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
    const result = await command(target, method, params);
    if (method === "DOM.setFileInputFiles") selected = [];
    return result;
  });
  await expect(setInputFiles(input)).rejects.toThrow(/FILE_SELECTION_UNCONFIRMED.*retry/);
  expect(mock.debugger.sendCommand.mock.calls.filter(call =>
    call[1] === "DOM.setFileInputFiles")).toHaveLength(1);
});

it("warns about side effects on command and post-selection cleanup failures", async () => {
  const command = mock.debugger.sendCommand.getMockImplementation()!;
  for (const failMethod of ["DOM.setFileInputFiles", "Runtime.releaseObject"]) {
    mock.debugger.sendCommand.mockClear();
    mock.debugger.sendCommand.mockImplementation(async (target, method, params) => {
      if (method === failMethod) throw new Error("Controlled failure.");
      return await command(target, method, params);
    });
    await expect(setInputFiles(input)).rejects
      .toThrow(/FILE_SELECTION_UNCONFIRMED.*already have processed/);
    expect(mock.debugger.sendCommand.mock.calls.filter(call =>
      call[1] === "DOM.setFileInputFiles")).toHaveLength(1);
    expect(mock.debugger.sendCommand.mock.calls.some(call =>
      call[1] === "Runtime.callFunctionOn"
      && call[2].functionDeclaration.includes("this.dispose()"))).toBe(true);
  }
});
