import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  FindInputSchema, FormInputInputSchema, GetPageTextInputSchema,
  ReadPageInputSchema, TOOL_DEFINITIONS,
} from "../src/schemas.js";

const base = { tabId: 1, backendNodeId: 2 };

describe("P1 tool inputs", () => {
  it("shares read_page text limits and defaults", () => {
    for (const maxChars of [undefined, 1000, 200000, 999, 200001, 1.5]) {
      const args = { tabId: 1, maxChars };
      expect(GetPageTextInputSchema.safeParse(args).success)
        .toBe(ReadPageInputSchema.safeParse(args).success);
    }
    expect(GetPageTextInputSchema.parse({ tabId: 1 }).maxChars).toBe(50000);
    expect(GetPageTextInputSchema.parse({ tabId: 1 }).includeFrames).toBe(false);
    expect(GetPageTextInputSchema.parse({ tabId: 1, includeFrames: true }))
      .toMatchObject({ includeFrames: true });
    expect(GetPageTextInputSchema.safeParse({ tabId: 1, includeFrames: "true" })
      .success).toBe(false);
    expect(ReadPageInputSchema.safeParse({ tabId: 1, includeFrames: true }).success)
      .toBe(false);
    expect(GetPageTextInputSchema.safeParse({ tabId: 0 }).success).toBe(false);
    expect(GetPageTextInputSchema.safeParse({ tabId: 1, extra: 1 }).success)
      .toBe(false);
  });

  it("bounds find queries and describes substring matching", () => {
    for (const query of ["x", "x".repeat(200)]) {
      expect(FindInputSchema.parse({ tabId: 1, query }).query).toBe(query);
    }
    for (const query of ["", "x".repeat(201), true, undefined]) {
      expect(FindInputSchema.safeParse({ tabId: 1, query }).success).toBe(false);
    }
    expect(FindInputSchema.safeParse({ tabId: 1, query: "x", extra: 1 }).success)
      .toBe(false);
    expect(TOOL_DEFINITIONS.find((tool) => tool.name === "find")?.description)
      .toContain("case-insensitive substring match");
  });

  it.each([true, false, 42, "x", "x".repeat(65536)])(
    "accepts supported form value %#", (value) => {
      expect(FormInputInputSchema.parse({ ...base, value }).value).toBe(value);
    },
  );

  it.each([undefined, null, {}, [], "x".repeat(65537), Infinity])(
    "rejects unsupported form value %#", (value) => {
      expect(FormInputInputSchema.safeParse({ ...base, value }).success).toBe(false);
    },
  );

  it("keeps the form union at field level and rejects extra keys", () => {
    const schema = z.toJSONSchema(FormInputInputSchema);
    expect(schema.type).toBe("object");
    expect(schema.anyOf).toBeUndefined();
    expect(schema.properties?.value).toMatchObject({ anyOf: [
      { type: "string", maxLength: 65536 }, { type: "boolean" }, { type: "number" },
    ] });
    expect(FormInputInputSchema.safeParse({ ...base, value: true, extra: 1 }).success)
      .toBe(false);
    expect(FormInputInputSchema.safeParse({ ...base, backendNodeId: 0, value: 1 })
      .success).toBe(false);
  });
});
