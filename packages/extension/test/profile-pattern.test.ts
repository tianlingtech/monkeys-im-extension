import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

it("uses a valid HTML v-mode pattern and preserves profile name validation", async () => {
  const html = await readFile(new URL("../options.html", import.meta.url), "utf8");
  const pattern = /pattern="([^"]+)"/.exec(html)?.[1];
  expect(pattern).toBeDefined();
  const validator = new RegExp(`^(?:${pattern})$`, "v");
  for (const name of ["default", "profile3", "no-login", "profile_2"]) {
    expect(validator.test(name), name).toBe(true);
  }
  for (const name of ["", "Bad Name", "../default", "-profile", "a/b"]) {
    expect(validator.test(name), name).toBe(false);
  }
});
