import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let mock: ReturnType<typeof createChromeMock>;
let History: typeof import("../src/observation/history-store.js").ObservationHistory;
const captureId = "11111111-1111-4111-8111-111111111111";
const key = "mie.observationHistory.v1";
const message = (text: string) => ({
  level: "log", text, url: "https://user:pass@example.test/path?token=secret#private",
  receivedAt: 1,
});

beforeEach(async () => {
  vi.resetModules();
  mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  History = (await import("../src/observation/history-store.js")).ObservationHistory;
});

it("defaults off, persists sanitized snapshots and restores without CDP", async () => {
  const history = new History();
  await history.ready();
  history.record(captureId, 1, "console", message("before"));
  expect((await history.read({})).records).toHaveLength(0);
  expect(mock.storage.local.set).not.toHaveBeenCalled();
  await history.configure(true);
  history.record(captureId, 1, "console", message('{"token":"private","ok":1}'));
  const saved = await history.read({});
  expect(saved.records).toHaveLength(1);
  expect(JSON.stringify(saved.records)).not.toContain("private");
  expect(saved.records[0].entry.url).toBe("https://example.test/path");
  const restored = new History();
  expect((await restored.read({})).records).toEqual(saved.records);
  expect((await restored.status()).enabled).toBe(true);
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
});

it("clears after an old in-flight write without resurrecting it", async () => {
  const history = new History();
  await history.configure(true);
  const original = mock.storage.local.set.getMockImplementation()!;
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  mock.storage.local.set.mockImplementationOnce(async (value) => {
    started();
    await new Promise<void>((resolve) => { release = resolve; });
    await original(value);
  });
  history.record(captureId, 1, "console", message("old"));
  await waiting;
  const clear = history.clear();
  release();
  await clear;
  expect((await new History().read({})).records).toHaveLength(0);
});

it("retains records when disabled and does not clear unrelated storage", async () => {
  await mock.storage.local.set({ unrelated: "keep" });
  const history = new History();
  await history.configure(true);
  history.record(captureId, 1, "console", message("kept"));
  await history.configure(false);
  history.record(captureId, 1, "console", message("ignored"));
  expect((await history.read({})).records).toHaveLength(1);
  expect((await history.clear()).enabled).toBe(false);
  expect(await mock.storage.local.get("unrelated")).toEqual({ unrelated: "keep" });
});

it("rejects invalid persisted data until explicit clear", async () => {
  await mock.storage.local.set({ [key]: { version: 900, records: ["secret"] } });
  const history = new History();
  expect((await history.status()).error).not.toBeNull();
  await expect(history.read({})).rejects.toThrow();
  await expect(history.configure(true)).rejects.toThrow();
  expect((await mock.storage.local.get(key))[key]).toEqual({
    version: 900, records: ["secret"],
  });
  const cleared = await history.clear();
  expect(cleared).toMatchObject({ count: 0, enabled: false, error: null });
});

it("paginates the retained append order and rejects an evicted cursor", async () => {
  const history = new History();
  await history.configure(true);
  history.record(captureId, 1, "console", message("old"));
  const old = (await history.read({})).records[0].id;
  for (let i = 0; i < 1005; i += 1) {
    history.record(captureId, 1, "console", message(String(i)));
  }
  const first = await history.read({ limit: 7, captureId, kind: "console" });
  expect(first).toMatchObject({ count: 1000, dropped: 6, omitted: 993 });
  expect(first.records[0].entry).toMatchObject({ text: "1004" });
  const second = await history.read({ limit: 7, beforeId: first.nextCursor! });
  expect(second.records[0].entry).toMatchObject({ text: "997" });
  expect(new Set([...first.records, ...second.records].map((r) => r.id)).size).toBe(14);
  await expect(history.read({ beforeId: old })).rejects.toThrow("expired");
  expect((await history.read({ tabId: 2 })).records).toHaveLength(0);
});

it("bounds UTF-8 storage and paginates from the last actually returned record", async () => {
  const history = new History();
  await history.configure(true);
  for (let i = 0; i < 1000; i += 1) {
    history.record(captureId, 1, "console", message("😀".repeat(500)));
  }
  const first = await history.read({ limit: 200 });
  expect(first.count).toBeLessThan(1000);
  expect(first.dropped).toBeGreaterThan(0);
  expect(JSON.stringify(first).length).toBeLessThanOrEqual(50000);
  expect(first.nextCursor).toBe(first.records.at(-1)!.id);
  const persisted = (await mock.storage.local.get(key))[key];
  expect(new TextEncoder().encode(JSON.stringify(persisted)).length)
    .toBeLessThanOrEqual(2000000);
  const second = await history.read({ beforeId: first.nextCursor!, limit: 200 });
  expect(second.records.some((r) => first.records.some((a) => a.id === r.id))).toBe(false);
});

it("reports write errors, pauses new records, and retries explicitly", async () => {
  const history = new History();
  await history.configure(true);
  mock.storage.local.set.mockRejectedValueOnce(new Error("private token value"));
  history.record(captureId, 1, "console", message("before error"));
  await expect(history.read({})).rejects.toThrow("History write failed");
  const failed = await history.status();
  expect(failed.error).not.toContain("private token");
  history.record(captureId, 1, "console", message("paused"));
  expect((await history.status()).count).toBe(1);
  await history.configure(true);
  history.record(captureId, 1, "console", message("after retry"));
  expect((await history.read({})).records).toHaveLength(2);
});

it("does not wait for writes of future events and rejects reads crossing clear", async () => {
  const history = new History();
  await history.configure(true);
  const original = mock.storage.local.set.getMockImplementation()!;
  const releases: Array<() => void> = [];
  mock.storage.local.set.mockImplementation(async (value) => {
    await new Promise<void>((resolve) => releases.push(resolve));
    await original(value);
  });
  history.record(captureId, 1, "console", message("first"));
  await vi.waitFor(() => expect(releases).toHaveLength(1));
  const reading = history.read({});
  await new Promise<void>((resolve) => setImmediate(resolve));
  history.record(captureId, 1, "console", message("future"));
  releases[0]!();
  const first = await reading;
  expect(first.records).toHaveLength(1);
  await vi.waitFor(() => expect(releases).toHaveLength(2));
  const crossing = history.read({});
  const rejected = expect(crossing).rejects.toThrow("cleared");
  await new Promise<void>((resolve) => setImmediate(resolve));
  const clearing = history.clear();
  await new Promise<void>((resolve) => setImmediate(resolve));
  releases[1]!();
  await rejected;
  await vi.waitFor(() => expect(releases).toHaveLength(3));
  releases[2]!();
  await clearing;
  expect((await new History().read({})).records).toHaveLength(0);
});

it("redacts truncated JSON credentials before writing", async () => {
  const history = new History();
  await history.configure(true);
  history.record(captureId, 1, "console", message('{"token":"private-unterminated'));
  const result = await history.read({});
  expect(JSON.stringify(result.records)).not.toContain("private-unterminated");
  expect(JSON.stringify((await mock.storage.local.get(key))[key]))
    .not.toContain("private-unterminated");
});

it("keeps arbitrary malformed JSON text from disabling the recorder", async () => {
  const history = new History();
  await history.configure(true);
  history.record(captureId, 1, "console", message('{"\\q":"ordinary"}'));
  expect((await history.read({})).records).toHaveLength(1);
  expect((await history.status()).error).toBeNull();
});

it("returns a committed snapshot when coalescing evicts never-written records", async () => {
  const history = new History();
  await history.configure(true);
  const original = mock.storage.local.set.getMockImplementation()!;
  let release!: () => void;
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  mock.storage.local.set.mockImplementationOnce(async (value) => {
    started();
    await new Promise<void>((resolve) => { release = resolve; });
    await original(value);
  });
  history.record(captureId, 1, "console", message("first write"));
  await waiting;
  history.record(captureId, 1, "console", message("never written"));
  const reading = history.read({ limit: 2 });
  await new Promise<void>((resolve) => setImmediate(resolve));
  for (let i = 0; i < 1005; i += 1) {
    history.record(captureId, 1, "console", message(`new${i}`));
  }
  release();
  const result = await reading;
  expect(result.records[0].entry).toMatchObject({ text: "new1004" });
  const persisted = (await mock.storage.local.get(key))[key] as { records: Array<{ id: string }> };
  expect(result.records.every((r) => persisted.records.some((saved) => saved.id === r.id)))
    .toBe(true);
});
