import { expect, it } from "vitest";
import { z } from "zod";
import { FindInputSchema } from "../src/schemas.js";

it("accepts semantic filters and keeps query defaults", () => {
  expect(FindInputSchema.parse({ tabId: 1, role: "button" }))
    .toEqual({ tabId: 1, role: "button", exact: false });
  expect(FindInputSchema.parse({ tabId: 1, query: "Save" }).exact).toBe(false);
  for (const name of ["Save", "", " \t\n", "x".repeat(200)]) {
    expect(FindInputSchema.safeParse({ tabId: 1, name, exact: true }).success).toBe(true);
  }
  const json = z.toJSONSchema(FindInputSchema, { io: "input" });
  expect(json.type).toBe("object");
  expect(json.required).toEqual(["tabId"]);
});

it.each([
  {}, { exact: true }, { query: "Save", exact: true }, { role: " " },
  { name: "" }, { name: " \n\t" }, { role: "x".repeat(101) },
  { name: "x".repeat(201) }, { role: 1 }, { name: null },
  { role: "button", exact: "true" }, { query: "Save", extra: true },
])("rejects invalid query combinations before browser dispatch: %j", (args) => {
  expect(FindInputSchema.safeParse({ tabId: 1, ...args }).success).toBe(false);
});
