import { expect, it } from "vitest";
import { z } from "zod";
import {
  PreparedPasswordInputSchema, SetPasswordFromFileInputSchema,
} from "../src/schemas.js";

const input = { tabId: 1, backendNodeId: 2, filePath: "/private/tmp/dummy.key",
  expectedOrigin: "https://example.test", expectedPathname: "/password" };

it("exposes five required fields plus profile and rejects prepared data", () => {
  const schema = z.toJSONSchema(SetPasswordFromFileInputSchema);
  expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
    "backendNodeId", "expectedOrigin", "expectedPathname", "filePath", "profile", "tabId",
  ]);
  expect(SetPasswordFromFileInputSchema.parse(input)).toEqual(input);
  for (const extra of [{ secret: "dummy" }, { value: "dummy" }, { frameId: "f" }]) {
    expect(SetPasswordFromFileInputSchema.safeParse({ ...input, ...extra }).success)
      .toBe(false);
  }
});

it.each([
  { expectedOrigin: "https://example.test/" },
  { expectedOrigin: "https://user:dummy@example.test" },
  { expectedOrigin: "null" }, { expectedOrigin: "file://" },
  { expectedPathname: "//evil.test/path" },
  { expectedPathname: "/password?secret=dummy" },
  { expectedPathname: "/password#fragment" },
  { filePath: "relative.key" }, { filePath: "/tmp/a\0b" },
])("rejects ambiguous target/source %j", (change) => {
  expect(SetPasswordFromFileInputSchema.safeParse({ ...input, ...change }).success)
    .toBe(false);
});

it("keeps the native secret separate and bounds UTF-8 bytes", () => {
  const { filePath: _file, ...target } = input;
  expect(PreparedPasswordInputSchema.parse({ ...target, secret: " dummy\n" }).secret)
    .toBe(" dummy\n");
  for (const secret of ["", "a\0b", "密".repeat(2000)]) {
    expect(PreparedPasswordInputSchema.safeParse({ ...target, secret }).success)
      .toBe(false);
  }
});
