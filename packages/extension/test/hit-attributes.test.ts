import { expect, it } from "vitest";

import { hitAttributes } from "../src/tools/hit-attributes.js";

it("never reports a form control's value attribute", () => {
  const result = hitAttributes([
    "type", "password", "VALUE", "hunter2", "id", "pw",
  ]);
  expect(result).toEqual({ attributes: ["type", "password", "id", "pw"] });
  expect(JSON.stringify(result)).not.toContain("hunter2");
  expect(hitAttributes(["aria-label", "value"]))
    .toEqual({ attributes: ["aria-label", "value"] });
  expect(hitAttributes(undefined)).toEqual({ attributes: [] });
});

it.each([
  ["data:image/png;base64,private-pixels", "image/png"],
  [" DATA:image/jpeg;base64,private-pixels", "image/jpeg"],
  ["data:;base64,private-pixels", "unspecified"],
  ["data:text/plain,private-pixels", "text/plain"],
])("summarizes a data URL without exposing its payload: %s", (url, mime) => {
  const result = hitAttributes(["src", url, "alt", "preview"]);
  expect(result.attributes).toEqual(["src",
    `[data URL omitted; mime=${mime}; length=${url.length}]`, "alt", "preview"]);
  expect(result.attributesTruncated).toBe(true);
  expect(JSON.stringify(result)).not.toContain("private-pixels");
});

it("bounds a large data URL without retaining any image bytes", () => {
  const result = hitAttributes(["src", "data:image/png;base64," + "A".repeat(65_842)]);
  expect(JSON.stringify(result).length).toBeLessThan(200);
  expect(result.attributes[1]).toContain("length=65864");
  expect(result.attributes[1]).not.toContain("AAAA");
});

it("bounds long ordinary values and reports their original length", () => {
  const result = hitAttributes(["title", "x".repeat(600), "id", "button"]);
  expect(result.attributes[1]!.length).toBeLessThanOrEqual(512);
  expect(result.attributes[1]).toMatch(/\[truncated; length=600\]$/);
  expect(result.attributes.slice(2)).toEqual(["id", "button"]);
  expect(result.attributesTruncated).toBe(true);
});

it("bounds JSON output including escaped values and attribute count", () => {
  const input = Array.from({ length: 100 }, (_, index) =>
    [`data-${index}`, '\u0000"\\'.repeat(100)]).flat();
  const result = hitAttributes(input);
  expect(JSON.stringify(result.attributes).length).toBeLessThanOrEqual(4096);
  expect(result.attributes.length).toBeLessThanOrEqual(64);
  expect(result.attributesOmitted).toBe(100 - result.attributes.length / 2);
  expect(result.attributesTruncated).toBe(true);
});

it("omits overlong names while retaining short attributes and filtering values", () => {
  const result = hitAttributes(["x".repeat(129), "long-name", "id", "short",
    "value", "private-value"]);
  expect(result.attributes).toEqual(["id", "short"]);
  expect(result.attributesOmitted).toBe(1);
  expect(result.attributesTruncated).toBe(true);
  expect(JSON.stringify(result)).not.toContain("private-value");
});
