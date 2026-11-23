import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ReadConsoleMessagesInputSchema as ConsoleSchema,
  ReadNetworkRequestsInputSchema as NetworkSchema,
  TOOL_DEFINITIONS,
} from "../src/schemas.js";

describe("observation tool contract", () => {
  it("exports tools with flat schemas and complete defaults", () => {
    expect(TOOL_DEFINITIONS.slice(9, 11).map((tool) => tool.name)).toEqual([
      "read_console_messages", "read_network_requests",
    ]);
    expect(ConsoleSchema.parse({ tabId: 1 })).toEqual({
      tabId: 1, limit: 100, clear: false, onlyErrors: false, includeSubSessions: false,
    });
    expect(NetworkSchema.parse({ tabId: 1 })).toEqual({
      tabId: 1, limit: 100, clear: false, includeSubSessions: false,
    });
    for (const schema of [ConsoleSchema, NetworkSchema]) {
      const json = z.toJSONSchema(schema);
      expect(json.type).toBe("object");
      expect(json.anyOf).toBeUndefined();
    }
  });

  it.each([0, 201, 1.5, "100", null])("rejects invalid limit %s", (limit) => {
    for (const schema of [ConsoleSchema, NetworkSchema]) {
      expect(schema.safeParse({ tabId: 1, limit }).success).toBe(false);
    }
  });

  it("validates filters, flags, tab IDs and unknown fields", () => {
    for (const [schema, key] of [
      [ConsoleSchema, "pattern"], [NetworkSchema, "urlPattern"],
    ] as const) {
      for (const value of ["", "a".repeat(201), 1]) {
        expect(schema.safeParse({ tabId: 1, [key]: value }).success).toBe(false);
      }
      expect(schema.parse({ tabId: 1, [key]: "[.*", limit: 200, clear: true }))
        .toMatchObject({ [key]: "[.*", limit: 200, clear: true });
      for (const args of [{ tabId: 0 }, { tabId: 1, extra: true },
        { tabId: 1, clear: "true" }]) {
        expect(schema.safeParse(args).success).toBe(false);
      }
    }
    expect(ConsoleSchema.safeParse({ tabId: 1, onlyErrors: 1 }).success).toBe(false);
  });
});
