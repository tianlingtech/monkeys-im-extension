import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readGraphics } from "../src/tools/graphics-diagnostics-page.js";

class Canvas {
  width = 640;
  height = 480;
  shadowRoot = null;
  visible = true;
  rect = { x: 5, y: 10, width: 320, height: 240 };
  getContext = vi.fn(() => { throw new Error("Context creation forbidden."); });
  toDataURL = vi.fn(() => { throw new Error("Pixel read forbidden."); });
  get textContent() { throw new Error("private-text-canary"); }
  get value() { throw new Error("private-value-canary"); }
  get id() { throw new Error("private-id-canary"); }
  checkVisibility() { return this.visible; }
  getBoundingClientRect() { return this.rect; }
}
let nodes: object[];
beforeEach(() => {
  nodes = [];
  const doc = { nodes,
    createTreeWalker: (root: { nodes: object[] }) => {
      let index = 0;
      return { nextNode: () => root.nodes[index++] ?? null };
    },
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("NodeFilter", { SHOW_ELEMENT: 1 });
  vi.stubGlobal("HTMLCanvasElement", Canvas);
  vi.stubGlobal("innerWidth", 400);
  vi.stubGlobal("innerHeight", 300);
  vi.stubGlobal("devicePixelRatio", 2);
});
afterEach(() => vi.unstubAllGlobals());

it("returns layout metadata without context, pixels, text, values or attributes", () => {
  const canvas = new Canvas();
  nodes.push(canvas);
  expect(readGraphics(10, 2000)).toMatchObject({
    viewport: { width: 400, height: 300, devicePixelRatio: 2 },
    canvases: [{ index: 0, buffer: { width: 640, height: 480 },
      rect: canvas.rect, cssVisible: true, intersectsViewport: true,
      webgl: { contextLost: "unknown" } }],
    truncated: false,
  });
  expect(canvas.getContext).not.toHaveBeenCalled();
  expect(canvas.toDataURL).not.toHaveBeenCalled();
  expect(JSON.stringify(readGraphics(10, 2000))).not.toContain("canary");
});

it("distinguishes CSS-hidden, zero-size and offscreen canvases", () => {
  const hidden = new Canvas(); hidden.visible = false;
  const zero = new Canvas(); zero.rect.width = 0;
  const offscreen = new Canvas(); offscreen.rect.x = 500;
  nodes.push(hidden, zero, offscreen);
  const result = readGraphics(10, 2000).canvases;
  expect(result.map((item) => item.cssVisible)).toEqual([false, false, true]);
  expect(result.map((item) => item.intersectsViewport)).toEqual([true, false, false]);
});

it("includes open shadow roots and marks output and scan limits", () => {
  nodes.push({ shadowRoot: { nodes: [new Canvas(), new Canvas()] } });
  expect(readGraphics(10, 2000).canvases).toHaveLength(2);
  expect(readGraphics(1, 2000)).toMatchObject({ truncated: true });
  expect(readGraphics(10, 1)).toMatchObject({ scannedElements: 1, truncated: true });
});
