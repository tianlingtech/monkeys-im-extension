import { expect, it } from "vitest";
import { z } from "zod";

import {
  ReadNetworkRequestInputSchema as Schema, TOOL_DEFINITIONS,
} from "../src/schemas.js";

it("appends a flat network detail tool with complete defaults", () => {
  expect(TOOL_DEFINITIONS.at(11)?.name).toBe("read_network_request");
  expect(Schema.parse({ tabId: 1, requestId: "r" })).toEqual({
    tabId: 1, requestId: "r", maxChars: 20_000, includeHeaders: true,
    includeBody: true, includeRequestBody: false,
  });
  expect(z.toJSONSchema(Schema).type).toBe("object");
  expect(Schema.parse({ tabId: 1, requestId: "r", maxChars: 1, includeBody: false }))
    .toMatchObject({ maxChars: 1, includeBody: false });
});

it.each([
  { tabId: 0 }, { requestId: "" }, { requestId: "r".repeat(1025) },
  { maxChars: 0 }, { maxChars: 50_001 }, { maxChars: 1.5 },
  { includeBody: "false" }, { includeRequestBody: "false" }, { extra: true },
])("rejects invalid detail input %j", (invalid) => {
  expect(Schema.safeParse({ tabId: 1, requestId: "r", ...invalid }).success)
    .toBe(false);
});
