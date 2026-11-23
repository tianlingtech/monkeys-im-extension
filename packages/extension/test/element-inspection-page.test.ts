import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inspectNode } from "../src/tools/element-inspection-page.js";

class FakeElement {
  isConnected = true;
  ownerDocument = {};
  id = "message";
  tagName = "INPUT";
  value = "";
  textContent = "";
  attributes: { name: string; value: string }[] = [];
  clientWidth = 120;
  clientHeight = 20;
  scrollWidth = 300;
  scrollHeight = 20;
  getAttribute(name: string) {
    return this.attributes.find((item) => item.name === name)?.value ?? null;
  }
  matches(selector: string) {
    return selector.includes('type="password"')
      && this.getAttribute("type") === "password";
  }
  cloneNode() { return this; }
  querySelectorAll() { return []; }
  checkVisibility() { return true; }
  getBoundingClientRect() {
    return { x: 0, y: 0, width: 120, height: 20, top: 0, right: 120,
      bottom: 20, left: 0 };
  }
}
let node: FakeElement;
beforeEach(() => {
  node = new FakeElement();
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("document", node.ownerDocument);
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "block" }));
});
afterEach(() => vi.unstubAllGlobals());

it("compares full values beyond the output prefix", () => {
  node.value = "a".repeat(4000) + "b";
  const inspect = (expected: string, match: string) => inspectNode.call(
    node as unknown as Element, { state: "value", expected, match },
  );
  expect(inspect("a".repeat(4000), "equals")).toMatchObject({
    contentMatched: false, valueTruncated: true, value: "a".repeat(4000),
  });
  expect(inspect("b", "contains")).toMatchObject({ contentMatched: true });
  node.textContent = node.value;
  expect(inspectNode.call(node as unknown as Element, {
    state: "text", expected: "b", match: "contains",
  })).toMatchObject({ contentMatched: true, textTruncated: true });
});

it("redacts sensitive content without comparing secrets", () => {
  node.value = "test-secret";
  node.textContent = "test-secret";
  node.attributes = [{ name: "type", value: "password" },
    { name: "title", value: "test-secret" },
    { name: "data-token", value: "test-secret" }];
  const result = inspectNode.call(node as unknown as Element, {
    state: "value", expected: "test-secret", match: "equals",
  });
  expect(result).toMatchObject({ sensitive: true, contentMatched: false,
    text: "[REDACTED]", value: "[REDACTED]" });
  expect(JSON.stringify(result)).not.toContain("test-secret");
});
