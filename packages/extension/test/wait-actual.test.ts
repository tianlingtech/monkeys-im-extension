import { expect, it } from "vitest";

import { compactActual } from "../src/tools/wait-actual.js";

const inspection = (text: string) => ({
  tag: "main", text, value: null, attached: true, textTruncated: false,
  rect: { x: 0 }, computedStyle: { display: "block" },
  clientWidth: 1, clientHeight: 1, scrollWidth: 1, scrollHeight: 1,
});
const long = `${"a".repeat(1000)}NEEDLE${"b".repeat(1000)}`;

it("drops layout fields from content waits only", () => {
  const text = { state: "text", expected: "x", match: "contains" };
  expect(compactActual(text, inspection("short"), false)).toEqual(
    { tag: "main", text: "short", value: null, attached: true, textTruncated: false });
  expect(compactActual({ state: "visible" }, inspection("short"), true))
    .toHaveProperty("rect");
  expect(compactActual(text, { attached: false }, false)).toEqual({ attached: false });
});

it("keeps only the text near a match and the full text on a miss", () => {
  const contains = { state: "text", expected: "NEEDLE", match: "contains" };
  expect(compactActual(contains, inspection(long), true)).toMatchObject({
    text: `${"a".repeat(100)}NEEDLE${"b".repeat(100)}`, textTruncated: true });
  expect(compactActual(contains, inspection(long), false))
    .toMatchObject({ text: long, textTruncated: false });
  expect(compactActual({ state: "text", expected: long }, inspection(long), true))
    .toMatchObject({ text: "a".repeat(200), textTruncated: true });
});
