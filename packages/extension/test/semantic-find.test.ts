import { beforeEach, expect, it, vi } from "vitest";
import { FindInputSchema } from "@mie/tool-defs/schemas";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let find: typeof import("../src/tools/find.js").find;
const node = (id: number, role: string, name: string, value = "") => ({
  nodeId: String(id), backendDOMNodeId: id,
  role: { value: role }, name: { value: name }, value: { value },
});

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  find = (await import("../src/tools/find.js")).find;
});

function tree(nodes: object[]) {
  mock.debugger.sendCommand.mockImplementation(async (_target, method) =>
    method === "Accessibility.getFullAXTree" ? { nodes } : {});
}

async function search(args: Record<string, unknown>) {
  return await find(FindInputSchema.parse({ tabId: 1, ...args }));
}

it("intersects exact roles, names and the legacy query", async () => {
  tree([node(1, "button", "Save"), node(2, "button", "Save draft"),
    node(3, "link", "Save"), node(4, "textbox", "Email", "Save")]);
  expect(await search({ role: " BUTTON ", name: "save" })).toEqual({
    content: '[ref_1] button "Save"\n[ref_2] button "Save draft"',
  });
  expect(await search({ role: "button", name: "Save", exact: true })).toEqual({
    content: '[ref_1] button "Save"',
  });
  expect(await search({ role: "button", name: "save", exact: true })).toEqual({
    content: "No elements matched the semantic filters.",
  });
  expect(await search({ role: "textbox", query: "save" })).toEqual({
    content: '[ref_4] textbox "Email" value="Save"',
  });
  expect(await search({ role: "but" })).toEqual({
    content: "No elements matched the semantic filters.",
  });
});

it("normalizes accessible name whitespace without changing rendered labels", async () => {
  const label = " Save\n\t draft\u00a0";
  tree([node(1, "button", label), node(2, "button", "")]);
  expect(await search({ name: " Save   draft ", exact: true })).toEqual({
    content: `[ref_1] button ${JSON.stringify(label)}`,
  });
  expect(await search({ role: "button", name: " \n", exact: true })).toEqual({
    content: '[ref_2] button ""',
  });
});

it("keeps legacy output and excludes ignored or missing references", async () => {
  tree([node(1, "button", "Save"), { ...node(2, "button", "Save"), ignored: true },
    { role: { value: "button" }, name: { value: "Save" } }]);
  expect(await search({ query: "SAVE" })).toEqual({ content: '[ref_1] button "Save"' });
  expect(await search({ query: "on sa" })).toEqual({
    content: 'No elements matched "on sa".',
  });
  expect(await search({ role: "button" })).toEqual({ content: '[ref_1] button "Save"' });
});

it("preserves document order and the existing 20 match limit", async () => {
  tree(Array.from({ length: 25 }, (_, i) => node(i + 1, "link", `Item ${i + 1}`)));
  const result = await search({ role: "link", name: "Item" });
  const lines = String(result.content).split("\n");
  expect(lines).toHaveLength(21);
  expect(lines[0]).toBe('[ref_1] link "Item 1"');
  expect(lines[19]).toBe('[ref_20] link "Item 20"');
  expect(lines[20]).toBe("More than 20 matches; narrow the query.");
});

function selectorTree(nodes: object[], matched: number[], error?: string) {
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    if (method === "Accessibility.getFullAXTree") return { nodes };
    if (method === "DOM.getDocument") return { root: { nodeId: 100 } };
    if (method === "DOM.querySelectorAll") {
      if (error) throw new Error(error);
      return { nodeIds: matched.map((id) => id + 1000) };
    }
    if (method === "DOM.describeNode") {
      return { node: { backendNodeId: (params as { nodeId: number }).nodeId - 1000 } };
    }
    return {};
  });
}

it("finds data-testid elements by CSS selector and combines filters", async () => {
  selectorTree([node(1, "button", "GPT-6 Luna"), node(2, "button", "Send"),
    node(3, "link", "Docs")], [1, 3]);
  expect(await search({ selector: '[data-testid="model-selector"]' })).toEqual({
    content: '[ref_1] button "GPT-6 Luna"\n[ref_3] link "Docs"',
  });
  expect(mock.debugger.sendCommand).toHaveBeenCalledWith(expect.anything(),
    "DOM.querySelectorAll", { nodeId: 100, selector: '[data-testid="model-selector"]' });
  expect(await search({ selector: "[data-testid]", role: "link" })).toEqual({
    content: '[ref_3] link "Docs"',
  });
});

it("reports selector misses and invalid selectors", async () => {
  selectorTree([node(1, "button", "Send")], []);
  expect(await search({ selector: "#missing" })).toEqual({
    content: 'No accessible elements matched selector "#missing".',
  });
  selectorTree([{ ...node(1, "textbox", "Prompt"), ignored: true }], [1]);
  expect((await search({ selector: "main textarea" })).content).toBe(
    'Selector "main textarea" matched 1 DOM element(s), but none are in the '
    + "accessibility tree (aria-hidden or inert; a dialog or menu may be open).");
  selectorTree([node(1, "button", "Send")], [1]);
  expect((await search({ selector: "button", name: "Stop" })).content)
    .toBe('No accessible elements matched selector "button".');
  selectorTree([], [], "DOM Error while querying");
  await expect(search({ selector: "[[" })).rejects.toThrow('Invalid CSS selector "[[".');
  expect(() => FindInputSchema.parse({ tabId: 1, selector: "a", frameId: "F" }))
    .toThrow("main frame only");
});

it("appends viewport boxes to same-named results when includeBox is set", async () => {
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    if (method === "Accessibility.getFullAXTree") {
      return { nodes: [node(1, "button", "More"), node(2, "button", "More")] };
    }
    if (method === "DOM.getBoxModel") {
      if ((params as { backendNodeId: number }).backendNodeId === 2) {
        throw new Error("Could not compute box model.");
      }
      return { model: { border: [10.4, 20, 42.4, 20, 42.4, 44, 10.4, 44] } };
    }
    return {};
  });
  expect(await search({ name: "More", includeBox: true })).toEqual({
    content: '[ref_1] button "More" box=[10,20,32,24]\n[ref_2] button "More"',
  });
  expect(await search({ name: "More" })).toEqual({
    content: '[ref_1] button "More"\n[ref_2] button "More"',
  });
  expect(() => FindInputSchema.parse({ tabId: 1, name: "x", includeBox: true,
    frameId: "F" })).toThrow("main frame only");
});

it("reports AX disabled without treating missing or malformed states as enabled", async () => {
  tree([true, false, "true", undefined].map((value, index) => ({
    ...node(index + 1, "button", `Button ${index}`),
    properties: [{ name: "disabled", value: { value } }, null],
  })));
  const result = await search({ role: "button" });
  expect(result.content).toBe('[ref_1] button "Button 0" disabled=true\n'
    + '[ref_2] button "Button 1"\n[ref_3] button "Button 2"\n'
    + '[ref_4] button "Button 3"');
});
