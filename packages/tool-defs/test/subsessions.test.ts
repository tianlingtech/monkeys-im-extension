import { expect, it } from "vitest";
import { z } from "zod";
import { ReadConsoleMessagesInputSchema, ReadNetworkRequestsInputSchema,
  ReadNetworkRequestInputSchema } from "../src/schemas.js";

it("accepts only boolean child selection on summary tools", () => {
  for (const schema of [ReadConsoleMessagesInputSchema, ReadNetworkRequestsInputSchema]) {
    expect(schema.parse({ tabId: 1 }).includeSubSessions).toBe(false);
    expect(schema.parse({ tabId: 1, includeSubSessions: true }).includeSubSessions).toBe(true);
    for (const includeSubSessions of [null, 1, "true", []]) {
      expect(schema.safeParse({ tabId: 1, includeSubSessions }).success).toBe(false);
    }
    expect(z.toJSONSchema(schema).type).toBe("object");
  }
});

it("preserves opaque session case and omission in details", () => {
  const input = { tabId: 1, requestId: "same" };
  expect(ReadNetworkRequestInputSchema.parse(input)).not.toHaveProperty("sessionId");
  expect(ReadNetworkRequestInputSchema.parse({ ...input, sessionId: "MiXeD" }).sessionId)
    .toBe("MiXeD");
  expect(ReadNetworkRequestInputSchema.safeParse({ ...input, sessionId: "x".repeat(1024) })
    .success).toBe(true);
  for (const sessionId of ["", "x".repeat(1025), null, 1, []]) {
    expect(ReadNetworkRequestInputSchema.safeParse({ ...input, sessionId }).success).toBe(false);
  }
  expect(ReadNetworkRequestInputSchema.safeParse({ ...input, includeSubSessions: true })
    .success).toBe(false);
});
