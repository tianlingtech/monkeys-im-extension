import { expect, it } from "vitest";
import { z } from "zod";
import { ObservationHistoryInputSchema as Schema } from "../src/schemas.js";

it("validates action-specific fields without injecting read defaults", () => {
  expect(Schema.parse({ action: "status" })).toEqual({ action: "status" });
  expect(Schema.parse({ action: "configure", enabled: true }))
    .toEqual({ action: "configure", enabled: true });
  expect(Schema.parse({ action: "read" })).toEqual({ action: "read" });
  expect(z.toJSONSchema(Schema, { io: "input" }).type).toBe("object");
});

it.each([
  {}, { action: "configure" }, { action: "read", enabled: false },
  { action: "status", limit: 1 }, { action: "clear", tabId: 1 },
  { action: "read", beforeId: "unknown" }, { action: "read", limit: 201 },
  { action: "configure", enabled: true, kind: "console" },
])("rejects invalid operation fields: %j", (input) => {
  expect(Schema.safeParse(input).success).toBe(false);
});
