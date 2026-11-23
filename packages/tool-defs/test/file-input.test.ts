import { expect, it } from "vitest";
import { z } from "zod";

import {
  PreparedFileInputInputSchema, SetInputFilesInputSchema as Schema,
  TOOL_DEFINITIONS,
} from "../src/schemas.js";

const input = { tabId: 1, backendNodeId: 2, files: [] };

it("appends a flat file input tool with explicit empty-array clear", () => {
  expect(TOOL_DEFINITIONS.find((tool) => tool.name === "set_input_files")?.name).toBe("set_input_files");
  expect(Schema.parse(input)).toEqual(input);
  expect(z.toJSONSchema(Schema).type).toBe("object");
  expect(Schema.parse({ ...input, files: ["/tmp/a 文件.txt", "C:\\tmp\\a.txt"] }).files)
    .toEqual(["/tmp/a 文件.txt", "C:\\tmp\\a.txt"]);
});

it.each([
  { files: undefined }, { files: "x" }, { files: ["relative.txt"] },
  { files: [""] }, { files: ["/tmp/a\0.txt"] }, { files: ["/".repeat(4097)] },
  { files: Array.from({ length: 11 }, () => "/tmp/a") },
  { tabId: 0 }, { backendNodeId: 0 }, { verifiedFiles: [] }, { extra: true },
])("rejects invalid file input %j", (invalid) => {
  expect(Schema.safeParse({ ...input, ...invalid }).success).toBe(false);
});

it("validates internal metadata separately from public input", () => {
  expect(PreparedFileInputInputSchema.parse({ ...input, verifiedFiles: [] }))
    .toMatchObject({ verifiedFiles: [] });
  expect(PreparedFileInputInputSchema.safeParse({ ...input, verifiedFiles: [
    { name: "file", size: 0 },
  ] }).success).toBe(false);
});
