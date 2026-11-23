import { expect, it } from "vitest";
import { GraphicsDiagnosticsInputSchema, GraphicsDiagnosticsResultSchema }
  from "../src/graphics-diagnostics.js";

it("defaults a bounded read and preserves explicit frame/profile selection", () => {
  expect(GraphicsDiagnosticsInputSchema.parse({ tabId: 1 })).toEqual({
    tabId: 1, maxCanvases: 10,
  });
  expect(GraphicsDiagnosticsInputSchema.parse({ tabId: 1, frameId: "opaque",
    profile: "no-login", maxCanvases: 20 })).toMatchObject({ frameId: "opaque" });
});

it.each([{ code: "return document.cookie" }, { selector: "body" },
  { maxCanvases: 0 }, { maxCanvases: 21 }, { frameId: "" }, { tabId: -1 }])(
  "rejects unsupported or unbounded input: %j", (extra) => {
    expect(GraphicsDiagnosticsInputSchema.safeParse({ tabId: 1, ...extra }).success)
      .toBe(false);
  },
);

it("refuses successful payloads with arbitrary page content", () => {
  expect(GraphicsDiagnosticsResultSchema.safeParse({
    frameId: "main", visibilityScope: "frame_local_css_and_viewport",
    viewport: { width: 400, height: 300, devicePixelRatio: 2 },
    canvases: [], scannedElements: 2, truncated: false, token: "private-canary",
  }).success).toBe(false);
});
