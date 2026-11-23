import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SERVER_ORIGIN,
  SERVER_STORAGE_KEY,
  ServerOriginSchema,
  readServerOrigin,
} from "../src/chat/server-origin.js";

afterEach(() => vi.unstubAllGlobals());

describe("chat server origin configuration", () => {
  it.each(["", "  ", "https://monkeys.im/"])("defaults %j to production", (value) => {
    expect(ServerOriginSchema.parse(value)).toBe(DEFAULT_SERVER_ORIGIN);
  });

  it.each([
    [" https://Preview.Example.test:443/ ", "https://preview.example.test"],
    ["https://service.example.test:8443/", "https://service.example.test:8443"],
    ["http://127.0.0.1:3210", "http://127.0.0.1:3210"],
    ["http://localhost:3210/", "http://localhost:3210"],
    ["http://[::1]:3210/", "http://[::1]:3210"],
  ])("normalizes an explicit origin %s", (value, expected) => {
    expect(ServerOriginSchema.parse(value)).toBe(expected);
  });

  it.each([
    "http://service.example.test",
    "https://service.example.test/api",
    "https://user:password@service.example.test",
    "https://service.example.test?token=canary",
    "https://service.example.test/#token",
    "javascript:alert(1)",
    "file:///tmp/file",
    "https://ser\nvice.example.test",
    "not-a-url",
    "http://localhost.evil.test:3210",
  ])("rejects unsafe or ambiguous origins %s", (value) => {
    expect(ServerOriginSchema.safeParse(value).success).toBe(false);
  });

  it("uses the default when settings are absent, validates persisted settings", async () => {
    const get = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        [SERVER_STORAGE_KEY]: { origin: "https://service.example.test/" },
      })
      .mockResolvedValueOnce({
        [SERVER_STORAGE_KEY]: { origin: "https://service.example.test/api" },
      });
    vi.stubGlobal("chrome", { storage: { local: { get } } });
    expect(await readServerOrigin()).toBe(DEFAULT_SERVER_ORIGIN);
    expect(await readServerOrigin()).toBe("https://service.example.test");
    await expect(readServerOrigin()).rejects.toThrow();
  });
});
