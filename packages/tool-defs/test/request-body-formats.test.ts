import { expect, it } from "vitest";
import { z } from "zod";
import { ReadNetworkRequestInputSchema as Schema } from "../src/schemas.js";

it("keeps the default text format implicit and all format inputs flat", () => {
  expect(Schema.parse({ tabId: 1, requestId: "r", includeRequestBody: true }))
    .not.toHaveProperty("requestBodyFormat");
  const schema = z.toJSONSchema(Schema, { io: "input" });
  expect(schema.type).toBe("object");
  expect(schema.required).toEqual(["tabId", "requestId"]);
  for (const requestBodyFormat of ["text", "base64", "multipart"]) {
    expect(Schema.parse({ tabId: 1, requestId: "r", includeRequestBody: true,
      requestBodyFormat })).toMatchObject({ requestBodyFormat });
    for (const includeRequestBody of [undefined, false]) {
      expect(Schema.safeParse({ tabId: 1, requestId: "r", includeRequestBody,
        requestBodyFormat }).success).toBe(false);
    }
  }
});

it.each([null, 1, "", "auto", "binary", "BASE64"])(
  "rejects unsupported format %s", (requestBodyFormat) => {
    expect(Schema.safeParse({ tabId: 1, requestId: "r", includeRequestBody: true,
      requestBodyFormat }).success).toBe(false);
  },
);
