import { beforeEach, describe, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

function setup(responses: Record<string, unknown>) {
  const mock = createChromeMock();
  mock.debugger.getTargets.mockResolvedValue([
    { id: "target", type: "page", title: "", url: "", attached: true, tabId: 3 },
  ]);
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    const response = responses[method];
    if (response instanceof Error) throw response;
    return response ?? {};
  });
  vi.stubGlobal("chrome", mock);
  return mock.debugger.sendCommand;
}

const node = (id: number, name = "Item", extra = {}) => ({
  backendDOMNodeId: id, role: { value: "button" }, name: { value: name }, ...extra,
});

beforeEach(() => vi.resetModules());

describe("find", () => {
  it("matches role, name and value ignoring case and invalid nodes", async () => {
    setup({ "Accessibility.getFullAXTree": { nodes: [
      node(1, "Save"), node(2, "Hidden", { ignored: true }),
      { name: { value: "Save" } }, null,
      node(3, "Email", { value: { value: "saved@example.com" } }),
    ] } });
    const { find } = await import("../src/tools/find.js");
    expect(await find({ tabId: 3, query: "SAVE" })).toEqual({
      content: '[ref_1] button "Save"\n'
        + '[ref_3] button "Email" value="saved@example.com"',
    });
    expect(await find({ tabId: 3, query: "BUTTON" })).toEqual({
      content: '[ref_1] button "Save"\n'
        + '[ref_3] button "Email" value="saved@example.com"',
    });
    expect(await find({ tabId: 3, query: "Hidden" })).toEqual({
      content: 'No elements matched "Hidden".',
    });
  });

  it("shows value hits without matching across field boundaries", async () => {
    setup({ "Accessibility.getFullAXTree": { nodes: [
      node(1, "Save"),
      node(3, "Email", {
        role: { value: "textbox" }, value: { value: "saved@example.com" },
      }),
    ] } });
    const { find } = await import("../src/tools/find.js");
    expect(await find({ tabId: 3, query: "SAVED@" })).toEqual({
      content: '[ref_3] textbox "Email" value="saved@example.com"',
    });
    for (const query of ["on sa", "mail sav"]) {
      expect(await find({ tabId: 3, query })).toEqual({
        content: `No elements matched "${query}".`,
      });
    }
  });

  it("walks childIds in document order", async () => {
    setup({ "Accessibility.getFullAXTree": { nodes: [
      { nodeId: "root", ignored: true, childIds: ["b", "a"] },
      node(1, "Item A", { nodeId: "a", parentId: "root" }),
      node(2, "Item B", { nodeId: "b", parentId: "root" }),
    ] } });
    const { find } = await import("../src/tools/find.js");
    expect(await find({ tabId: 3, query: "item" })).toEqual({
      content: '[ref_2] button "Item B"\n[ref_1] button "Item A"',
    });
  });

  it.each([20, 25])("caps %s matches with an overflow notice", async (count) => {
    setup({ "Accessibility.getFullAXTree": {
      nodes: Array.from({ length: count }, (_, index) => node(index + 1)),
    } });
    const { find } = await import("../src/tools/find.js");
    const { content } = await find({ tabId: 3, query: "item" });
    const lines = String(content).split("\n");
    expect(lines.filter((line) => line.startsWith("[ref_"))).toHaveLength(20);
    expect(lines).toHaveLength(count > 20 ? 21 : 20);
    if (count > 20) expect(lines.at(-1))
      .toBe("More than 20 matches; narrow the query.");
  });

  it("maps CDP failures to TOOL_ERROR", async () => {
    setup({ "Accessibility.getFullAXTree": new Error("AX unavailable.") });
    const { find } = await import("../src/tools/find.js");
    await expect(find({ tabId: 3, query: "x" })).rejects
      .toMatchObject({ code: "TOOL_ERROR", message: "AX unavailable." });
  });
});

describe("get_page_text", () => {
  const page = {
    title: "Article", url: "file:///article.html", sourceTag: "article", text: "Body",
  };

  it("keeps title, URL and source above a blank line", async () => {
    const send = setup({ "Runtime.evaluate": { result: { value: page } } });
    const { getPageText } = await import("../src/tools/get-page-text.js");
    expect(await getPageText({ tabId: 3, maxChars: 1000 })).toEqual({
      content: "Title: Article\nURL: file:///article.html\nSource: article\n\nBody",
    });
    expect(send).toHaveBeenCalledWith({ tabId: 3 }, "Runtime.evaluate",
      expect.objectContaining({ returnByValue: true }));
  });

  it("truncates only the body within the requested budget", async () => {
    setup({ "Runtime.evaluate": { result: { value: {
      ...page, text: "x".repeat(2000),
    } } } });
    const { getPageText } = await import("../src/tools/get-page-text.js");
    const { content } = await getPageText({ tabId: 3, maxChars: 1000 });
    expect(String(content)).toHaveLength(1000);
    expect(content).toContain(
      "Title: Article\nURL: file:///article.html\nSource: article",
    );
    expect(content).toMatch(/\[Truncated: output exceeded maxChars\.\]$/);
  });

  it.each([
    { exceptionDetails: { text: "Error" } },
    { result: { value: { ...page, text: 42 } } },
  ])("rejects page exceptions and malformed results %#", async (response) => {
    setup({ "Runtime.evaluate": response });
    const { getPageText } = await import("../src/tools/get-page-text.js");
    await expect(getPageText({ tabId: 3, maxChars: 1000 })).rejects
      .toMatchObject({ code: "TOOL_ERROR" });
  });
});

describe("form_input", () => {
  const input = { tabId: 3, backendNodeId: 8, value: "hello" };
  const responses = {
    "DOM.resolveNode": { object: { objectId: "node-8" } },
    "Runtime.callFunctionOn": { result: { value: { matched: true } } },
  };

  it("scrolls, resolves, calls with the value and releases the object", async () => {
    const send = setup(responses);
    const { formInput } = await import("../src/tools/form-input.js");
    expect(await formInput(input)).toEqual({ content: 'Set [ref_8] matched=true' });
    const calls = send.mock.calls.filter((call) => call[1] !== "Page.enable");
    expect(calls.map((call) => call[1]).slice(-4)).toEqual([
      "DOM.scrollIntoViewIfNeeded", "DOM.resolveNode",
      "Runtime.callFunctionOn", "Runtime.releaseObject",
    ]);
    expect(send).toHaveBeenCalledWith({ tabId: 3 }, "Runtime.callFunctionOn", {
      objectId: "node-8", functionDeclaration: expect.any(String),
      arguments: [{ value: "hello" }], returnByValue: true, silent: true,
    });
    expect(send).toHaveBeenLastCalledWith({ tabId: 3 }, "Runtime.releaseObject", {
      objectId: "node-8",
    });
  });

  it.each([
    { result: { value: { error: "Unsupported element." } } },
    { exceptionDetails: { text: "Exception" } },
    { result: { value: null } },
    new Error("CDP call failed."),
  ])("releases resolved objects on failure %#", async (response) => {
    const send = setup({ ...responses, "Runtime.callFunctionOn": response });
    const { formInput } = await import("../src/tools/form-input.js");
    await expect(formInput(input)).rejects.toMatchObject({ code: "TOOL_ERROR" });
    expect(send).toHaveBeenLastCalledWith({ tabId: 3 }, "Runtime.releaseObject", {
      objectId: "node-8",
    });
  });

  it("preserves page error messages", async () => {
    setup({ ...responses, "Runtime.callFunctionOn": {
      result: { value: { error: "option" } },
    } });
    const { formInput } = await import("../src/tools/form-input.js");
    await expect(formInput(input)).rejects.toMatchObject({
      code: "TOOL_ERROR", message: "No option matched the requested value.",
    });
  });

  it.each([
    "No node with given id", "Node is detached from document",
    '{"code":-32000,"message":"No node found for given backend id"}',
  ])("rejects resolve failures without calling the setter: %s", async (reason) => {
    const send = setup({ "DOM.resolveNode": new Error(reason) });
    const { formInput } = await import("../src/tools/form-input.js");
    await expect(formInput(input)).rejects.toMatchObject({
      code: "TOOL_ERROR", message: expect.stringContaining("ref is stale"),
    });
    expect(send.mock.calls.map((call) => call[1]))
      .not.toContain("Runtime.callFunctionOn");
  });

  it("clears through clear=true without an empty string argument", async () => {
    const send = setup({ ...responses, "Runtime.callFunctionOn": {
      result: { value: { matched: true } },
    } });
    const { formInput } = await import("../src/tools/form-input.js");
    const { FormInputInputSchema } = await import("@mie/tool-defs/schemas");
    const parsed = FormInputInputSchema.parse({ tabId: 3, backendNodeId: 8, clear: true });
    expect(await formInput(parsed)).toEqual({ content: 'Set [ref_8] matched=true' });
    expect(send).toHaveBeenCalledWith({ tabId: 3 }, "Runtime.callFunctionOn",
      expect.objectContaining({ arguments: [{ value: "" }] }));
    expect(() => FormInputInputSchema.parse({ tabId: 3, backendNodeId: 8 }))
      .toThrow("exactly one");
    expect(() => FormInputInputSchema.parse({
      tabId: 3, backendNodeId: 8, value: "x", clear: true })).toThrow("exactly one");
  });

  it("reports a controlled-form revert without echoing values", async () => {
    setup({ ...responses, "Runtime.callFunctionOn": {
      result: { value: { matched: false } },
    } });
    const { formInput } = await import("../src/tools/form-input.js");
    const { content } = await formInput({ ...input, value: "hot" });
    expect(content).toBe("Set [ref_8] matched=false");
  });

  it("reports the final checked state", async () => {
    setup({ ...responses, "Runtime.callFunctionOn": {
      result: { value: { checked: true } },
    } });
    const { formInput } = await import("../src/tools/form-input.js");
    expect(await formInput({ ...input, value: true }))
      .toEqual({ content: "Set [ref_8] checked=true" });
  });
});

describe("P1 rework regressions", () => {
  it.each([
    { type: "radio", checked: true, value: false, message: /select another radio/ },
    { type: "checkbox", checked: false, value: true, message: /checked state/ },
  ])("rejects unchanged $type after click", async (scenario) => {
    const send = setup({});
    const target = {
      tagName: "INPUT", type: scenario.type, checked: scenario.checked,
      click: vi.fn(), getAttribute: () => null, matches: () => false,
    };
    send.mockImplementation(async (_target, method, params) => {
      if (method === "DOM.resolveNode") return { object: { objectId: "node-8" } };
      if (method === "Runtime.callFunctionOn") {
        const setter = Function(`return (${params?.functionDeclaration})`)();
        return { result: { value: setter.call(target, scenario.value) } };
      }
      return {};
    });
    const { formInput } = await import("../src/tools/form-input.js");
    await expect(formInput({ tabId: 3, backendNodeId: 8, value: scenario.value }))
      .rejects.toMatchObject({ code: "TOOL_ERROR", message: scenario.message });
    expect(target.click).toHaveBeenCalledOnce();
    expect(target.checked).toBe(scenario.checked);
    expect(send).toHaveBeenLastCalledWith({ tabId: 3 }, "Runtime.releaseObject", {
      objectId: "node-8",
    });
  });

  it.each([
    { tool: "text", details: { text: "Body unavailable." } },
    { tool: "form", details: { text: "Setter failed." } },
    { tool: "text", details: {
      text: "Uncaught", exception: { description: "TypeError: body is null" },
    } },
    { tool: "form", details: {
      text: "Uncaught", exception: { description: "Error: framework setter" },
    } },
  ])("handles $tool exceptions at the privacy boundary %#", async ({ tool, details }) => {
    setup({
      "DOM.resolveNode": { object: { objectId: "node-8" } },
      "Runtime.evaluate": { exceptionDetails: details },
      "Runtime.callFunctionOn": { exceptionDetails: details },
    });
    const { getPageText } = await import("../src/tools/get-page-text.js");
    const { formInput } = await import("../src/tools/form-input.js");
    const result = tool === "text" ? getPageText({ tabId: 3, maxChars: 1000 })
      : formInput({ tabId: 3, backendNodeId: 8, value: "hello" });
    await expect(result).rejects.toMatchObject(tool === "text" ? {
      code: "TOOL_ERROR", cause: details,
      message: expect.stringContaining(details.exception?.description ?? details.text),
    } : {
      code: "TOOL_ERROR", message: "Form value evaluation failed. Page exception details are hidden.",
    });
  });
});
