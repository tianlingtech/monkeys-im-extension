import { beforeEach, expect, it, vi } from "vitest";
import { CookiesListInputSchema } from "@mie/tool-defs/schemas";
import { createChromeMock } from "./chrome-mock.js";

const cookie = (domain: string, value: string, extra: object = {}) => ({
  name: "chat-model", value, domain, hostOnly: !domain.startsWith("."), path: "/",
  secure: true, httpOnly: false, sameSite: "lax", session: false,
  expirationDate: 1_800_000_000, storeId: "0", ...extra,
});

let getAll: ReturnType<typeof vi.fn>;
let cookiesList: typeof import("../src/tools/cookies.js").cookiesList;

beforeEach(async () => {
  vi.resetModules();
  getAll = vi.fn();
  vi.stubGlobal("chrome", { ...createChromeMock(), cookies: { getAll } });
  cookiesList = (await import("../src/tools/cookies.js")).cookiesList;
});

it("lists cookies for a URL with redacted values", async () => {
  getAll.mockResolvedValue([cookie(".example.test", "demo-model"),
    cookie("preview.example.test", "secret-session", { session: true })]);
  const result = await cookiesList(CookiesListInputSchema.parse({
    url: "https://preview.example.test/task", name: "chat-model" }));
  expect(getAll).toHaveBeenCalledWith({
    url: "https://preview.example.test/task", name: "chat-model" });
  expect(result).toMatchObject({ total: 2, truncated: false, valueRedacted: true });
  const [parent, host] = result.cookies as Record<string, unknown>[];
  expect(parent).toMatchObject({ domain: ".example.test", hostOnly: false,
    expires: "2027-01-15T08:00:00.000Z", valueLength: 10 });
  expect(parent!.valueSha256).toMatch(/^[0-9a-f]{12}$/);
  expect(host).toMatchObject({ expires: null });
  expect(JSON.stringify(result)).not.toMatch(/demo-model|secret-session/);
});

it("strips a leading dot from domain and caps output", async () => {
  getAll.mockResolvedValue(Array.from({ length: 201 }, () => cookie(".example.test", "v")));
  const result = await cookiesList(CookiesListInputSchema.parse({ domain: ".example.test" }));
  expect(getAll).toHaveBeenCalledWith({ domain: "example.test" });
  expect(result).toMatchObject({ total: 201, truncated: true });
  expect(result.cookies).toHaveLength(200);
});

it("validates the filter and reports a missing permission", async () => {
  expect(() => CookiesListInputSchema.parse({})).toThrow("exactly one");
  expect(() => CookiesListInputSchema.parse({ url: "file:///x" })).toThrow();
  expect(() => CookiesListInputSchema.parse({
    url: "https://a.test", domain: "a.test" })).toThrow("exactly one");
  vi.stubGlobal("chrome", createChromeMock());
  await expect(cookiesList({ domain: "a.test" })).rejects.toThrow("cookies permission");
});
