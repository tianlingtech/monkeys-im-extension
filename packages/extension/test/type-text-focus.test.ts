import { beforeEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("chrome", createChromeMock());
});

async function fixture() {
  const { prepareTextFocus } = await import("../src/tools/type-text.js");
  const document = { activeElement: null as unknown };
  class Element {
    isConnected = true;
    ownerDocument = document;
    isContentEditable = false;
    tagName = "DIV";
    shadowRoot: { activeElement: unknown } | undefined;
    inert = false;
    focus() { document.activeElement = this; }
    contains(other: unknown) { return this === other; }
    matches() { return false; }
    closest() { return this.inert ? this : null; }
    id = "";
    attributes: Record<string, string> = {};
    getAttribute(name: string) { return this.attributes[name] ?? null; }
  }
  class Input extends Element {
    tagName = "INPUT";
    type = "text";
    disabled = false;
    readOnly = false;
  }
  class Textarea extends Element {
    tagName = "TEXTAREA";
    disabled = false;
    readOnly = false;
  }
  const run = (target: Element | null, targeted: boolean) => runInNewContext(
    `(${prepareTextFocus.toString()}).call(target, targeted)`, {
      document, target, targeted, HTMLElement: Element,
      HTMLInputElement: Input, HTMLTextAreaElement: Textarea,
    },
  );
  return { document, Element, Input, Textarea, run };
}

it("focuses explicit editable refs and resolves existing shadow focus", async () => {
  const f = await fixture();
  const textarea = new f.Textarea();
  expect(f.run(textarea, true)).toEqual({ tag: "textarea" });
  expect(f.document.activeElement).toBe(textarea);
  const host = new f.Element();
  host.shadowRoot = { activeElement: textarea };
  f.document.activeElement = host;
  expect(f.run(null, false)).toEqual({ tag: "textarea" });
  const editable = new f.Element();
  editable.isContentEditable = true;
  expect(f.run(editable, true)).toEqual({ tag: "div" });
  const input = new f.Input();
  input.attributes = { placeholder: "Ask anything", name: "q" };
  expect(f.run(input, true)).toEqual({
    tag: "input", type: "text", label: "Ask anything" });
});

it("rejects invalid, disabled, readonly and failed focus before insertion", async () => {
  const f = await fixture();
  expect(f.run(null, false)).toHaveProperty("error");
  expect(f.run(new f.Element(), true)).toHaveProperty("error");
  for (const patch of [
    { type: "checkbox" }, { disabled: true }, { readOnly: true },
    { isConnected: false }, { inert: true }, { focus() {} },
  ]) {
    const input = Object.assign(new f.Input(), patch);
    expect(f.run(input, true)).toHaveProperty("error");
  }
});

it("does not read or return a focused field value", async () => {
  const f = await fixture();
  const input = new f.Input();
  input.type = "password";
  Object.defineProperty(input,"value",{ get() { throw new Error("opaque-canary-731"); } });
  const result = f.run(input,true);
  expect(result).toEqual({ tag: "input", type: "password" });
  expect(JSON.stringify(result)).not.toContain("opaque-canary-731");
});
