import { describe, expect, it } from "vitest";

import { parseBody } from "../src/observation/network-body.js";

const read = (body: string): string =>
  parseBody({ body, base64Encoded: false }, 1000).text;

describe("charset-less response bodies", () => {
  it("restores UTF-8 text Chrome decoded as windows-1252", () => {
    const mojibake = "\u00e5\u02c6\u2020 \u00e6\u00a0\u00bc \u00e2\u201a\u00ac";
    expect(read(`data: {"delta":"${mojibake}"}\n\n`))
      .toBe('data: {"delta":"分 格 €"}\n\n');
  });

  it("keeps correctly decoded and genuine windows-1252 text", () => {
    expect(read("分数/价格")).toBe("分数/价格");
    expect(read("café")).toBe("café");
    expect(read("plain ascii")).toBe("plain ascii");
  });
});
