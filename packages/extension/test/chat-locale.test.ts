import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AccountLocaleSchema,
  supportedLocales,
  readUiLocale,
  writeUiLocale,
  localeKey,
} from "../src/chat/locales.js";
import { uiMessages, uiText } from "../src/chat/ui-messages.js";
import { noticeText } from "../src/chat/notice-language.js";

afterEach(() => vi.unstubAllGlobals());

describe("account UI language", () => {
  it.each([undefined, null, "", "unknown", "en-US", {}, 42])(
    "defaults an unset or invalid account language to English: %j",
    (value) => {
      expect(AccountLocaleSchema.parse(value)).toBe("en");
    },
  );

  it.each(supportedLocales)("has the same UI message keys for %s", (locale) => {
    expect(Object.keys(uiMessages(locale).mie).sort()).toEqual(
      Object.keys(uiMessages("en").mie).sort(),
    );
    for (const key of ["ask", "toolRead", "serverLabel"]) {
      expect(uiText(locale, key)).not.toBe(`mie.${key}`);
    }
    expect(uiText(locale, "fileLimit", { max: 10 })).toContain("10");
  });

  it("serializes per-origin locale cache writes and keeps only language codes", async () => {
    const values: Record<string, unknown> = {};
    vi.stubGlobal("chrome", {
      storage: {
        session: {
          get: vi.fn(async (key: string) => ({ [key]: values[key] })),
          set: vi.fn(async (next: Record<string, unknown>) => {
            Object.assign(values, next);
          }),
          remove: vi.fn(async (key: string) => {
            delete values[key];
          }),
        },
      },
    });
    const a = "https://a.example.test",
      b = "https://b.example.test";
    const writes = [
      writeUiLocale(a, "zh-CN"),
      writeUiLocale(a),
      writeUiLocale(a, "ja"),
      writeUiLocale(b, "en"),
    ];
    await Promise.all(writes);
    expect(await readUiLocale(a)).toBe("ja");
    expect(await readUiLocale(b)).toBe("en");
    expect(values).toEqual({ [localeKey(a)]: "ja", [localeKey(b)]: "en" });
    await writeUiLocale(a);
    expect(await readUiLocale(a)).toBe("en");
    expect(await readUiLocale(b)).toBe("en");
  });

  it("renders known notices in English by default and localizes the authorization prompt", () => {
    expect(noticeText("登录已过期, 请重新登录 Monkeys.", "en")).toBe(
      "Your session expired. Sign in to Monkeys again.",
    );
    expect(
      noticeText("请在新开的网页完成访问授权, 然后返回 MIE 重试登录.", "ja"),
    ).toContain("MIE");
    expect(
      noticeText("请在新开的网页完成访问授权, 然后返回 MIE 重试登录.", "ja"),
    ).not.toContain("请");
  });
});

it("keeps default English settings and service-open failures free of Chinese UI text", () => {
  expect(noticeText("无法读取或保存服务地址, 请重试.", "en")).toBe(
    "Cannot read or save the server address. Try again.",
  );
  expect(
    noticeText("无法打开服务网站, 请手动打开配置的聊天服务地址完成访问授权.", "en"),
  ).not.toMatch(/[\p{Script=Han}]/u);
});
