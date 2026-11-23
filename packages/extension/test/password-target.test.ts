import { runInNewContext } from "node:vm";
import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("chrome", createChromeMock());
});

async function fixture(change: Record<string, unknown> = {}) {
  const { setPasswordValue } = await import("../src/tools/password-input.js");
  const document = {};
  const location = { origin: "https://example.test", pathname: "/password" };
  const events: string[] = [];
  class Input {
    public isConnected = true;
    public ownerDocument = document;
    public type = "password";
    public readOnly = false;
    public disabled = false;
    private stored = "";
    public get value() { return this.stored; }
    public set value(value: string) { this.stored = value; }
    public matches() { return this.disabled; }
    public dispatchEvent(event: Event) { events.push(event.type); return true; }
  }
  const node = Object.assign(new Input(), change);
  const window: { top?: unknown } = {};
  window.top = window;
  const call = () => runInNewContext(`(${setPasswordValue.toString()})
    .call(node, secret, origin, pathname)`, {
    window, document, location, HTMLInputElement: Input, Event, node,
    secret: "dummy-canary", origin: "https://example.test", pathname: "/password",
  });
  return { call, node, window, location, events };
}

it("sets via the native setter, emits both events and returns only a status", async () => {
  const { call, node, events } = await fixture();
  expect(call()).toBe("ok");
  expect(node.value).toBe("dummy-canary");
  expect(events).toEqual(["input", "change"]);
});

it.each([
  { isConnected: false }, { ownerDocument: {} }, { type: "text" },
  { type: "hidden" }, { readOnly: true }, { disabled: true },
])("rejects live target mismatch before setting %j", async (change) => {
  const { call, node, events } = await fixture(change);
  expect(call()).toBe("target_mismatch");
  expect(node.value).toBe("");
  expect(events).toEqual([]);
});

it.each(["origin", "pathname", "iframe"])("rejects changed %s at execution", async (kind) => {
  const { call, node, location, window } = await fixture();
  if (kind === "origin") location.origin = "https://other.test";
  else if (kind === "pathname") location.pathname = "/other";
  else window.top = {};
  expect(call()).toBe("target_mismatch");
  expect(node.value).toBe("");
});

it("does not return a script error or claim success after a handler clears the value", async () => {
  const throwing = await fixture({ dispatchEvent() { throw new Error("dummy-canary"); } });
  expect(throwing.call()).toBe("failed");
  const clearing = await fixture();
  clearing.node.dispatchEvent = () => { clearing.node.value = ""; return true; };
  expect(clearing.call()).toBe("failed");
});
