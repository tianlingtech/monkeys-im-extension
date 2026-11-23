import { expect, it } from "vitest";
import { ScreenshotDiagnosticsInputSchema, ScreenshotDiagnosticMetadataSchema }
  from "../src/schemas.js";
import { NativeIncomingFrameSchema } from "../src/native-protocol.js";

const id = "d8649b1e-c6f5-4e35-a93e-9e9012dac309";
it("validates read-only filters and explicit clearing", () => {
  expect(ScreenshotDiagnosticsInputSchema.parse({})).toEqual({ action: "read" });
  expect(ScreenshotDiagnosticsInputSchema.parse({ action: "clear", profile: "work" }))
    .toEqual({ action: "clear", profile: "work" });
  for (const input of [{ action: "clear", limit: 1 }, { action: "clear", tabId: 3 },
    { action: "clear", diagnosticId: id }, { limit: 151 }, { tabId: -1 },
    { diagnosticId: "bad" }, { script: "private" }]) {
    expect(ScreenshotDiagnosticsInputSchema.safeParse(input).success).toBe(false);
  }
  expect(ScreenshotDiagnosticsInputSchema.parse({ limit: 150 }).limit).toBe(150);
});

it("preserves native error identity metadata and degrades malformed data only", () => {
  const response = { id: "request", type: "tool_response", error: {
    code: "TOOL_ERROR", message: "Original error.",
    data: { diagnosticId: id, diagnosticStatus: "pending" },
  } };
  expect(NativeIncomingFrameSchema.parse(response)).toEqual(response);
  expect(NativeIncomingFrameSchema.parse({ ...response, error: {
    ...response.error, data: { private: "unexpected value" },
  } })).toMatchObject({ error: { code: "TOOL_ERROR", message: "Original error.",
    data: { diagnosticStatus: "unavailable" } } });
  expect(ScreenshotDiagnosticMetadataSchema.safeParse({
    diagnosticStatus: "saved",
  }).success).toBe(false);
  expect(ScreenshotDiagnosticMetadataSchema.parse({ diagnosticStatus: "unavailable" }))
    .toEqual({ diagnosticStatus: "unavailable" });
});
