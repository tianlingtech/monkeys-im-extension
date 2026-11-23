import { expect, it } from "vitest";
import { contentQuadPoints } from "../src/tools/content-quad.js";
const viewport = { width: 500, height: 300 };

it("chooses a multiline content fragment instead of the bounding-box gap", () => {
  expect(contentQuadPoints({ quads: [
    [32, 48, 238, 48, 238, 75, 32, 75],
    [32, 108, 274, 108, 274, 135, 32, 135],
  ] }, viewport)).toEqual([{ x: 135, y: 61.5 }, { x: 153, y: 121.5 }]);
});

it("handles transformed quads and skips degenerate fragments", () => {
  expect(contentQuadPoints({ quads: [Array(8).fill(0),
    [10, 0, 30, 10, 20, 30, 0, 20]] }, viewport))
    .toEqual([{ x: 15, y: 15 }]);
});

it.each([{ quads: [] }, { quads: [Array(8).fill(0)] },
  { quads: [[0, 0, 1, 0, 1, Number.NaN, 0, 1]] },
  { quads: [[0, 0, 1]] }, {}])("rejects missing or invalid layout %j", (raw) => {
  expect(() => contentQuadPoints(raw, viewport)).toThrow();
});

it("skips offscreen fragments of links taller than the viewport", () => {
  expect(contentQuadPoints({ quads: [
    [32, -1460, 238, -1460, 238, -1430, 32, -1430],
    [32, 10, 274, 10, 274, 38, 32, 38],
  ] }, viewport)).toEqual([{ x: 153, y: 24 }]);
  expect(() => contentQuadPoints({ quads: [
    [32, 400, 238, 400, 238, 430, 32, 430],
  ] }, viewport)).toThrow(/inside the viewport/);
});
