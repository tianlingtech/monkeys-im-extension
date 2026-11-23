import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";
import type { ScreenshotRecord } from "../src/diagnostics/screenshot-record.js";

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const workerId = "d8649b1e-c6f5-4e35-a93e-9e9012dac309";
function record(outcome: ScreenshotRecord["callerOutcome"], at = Date.now()) {
  return { diagnosticId: crypto.randomUUID(), tabId: 1, workerId,
    workerStartedAt: at, requestedAt: at, extensionVersion: "0.9.0",
    toolDefsVersion: "0.24.0", chromeVersionHint: "154.0.0.0",
    input: { format: "png" as const, scale: 1 }, callerOutcome: outcome,
    cdpOutcome: "not_sent" as const };
}

async function setup(mock = createChromeMock()) {
  vi.stubGlobal("chrome", mock);
  const module = await import("../src/diagnostics/screenshot-store.js");
  const store = new module.ScreenshotStore();
  await store.ready();
  const read = () => store.read({ action: "read", limit: 150 }, workerId);
  return { mock, store, read, ...module };
}

it("keeps separate bounded failure and success histories then expires them", async () => {
  const { store, read, mock, SCREENSHOT_LOG_KEY } = await setup();
  for (let index = 0; index < 65; index += 1) {
    store.create(record("timeout", Date.now() + index));
    store.create(record("success", Date.now() + index + 100));
  }
  await vi.advanceTimersByTimeAsync(0);
  const current = await read();
  expect(current.records).toHaveLength(100);
  expect(current.records.filter((row) => row.callerOutcome === "timeout"))
    .toHaveLength(50);
  expect(current.records[0]!.requestedAt).toBeGreaterThan(
    current.records.at(-1)!.requestedAt);
  await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000 + 1000);
  expect((await read()).records).toEqual([]);
  await vi.advanceTimersByTimeAsync(0);
  expect((await mock.storage.local.get(SCREENSHOT_LOG_KEY))[SCREENSHOT_LOG_KEY])
    .toMatchObject({ records: [] });
});

it("supports id and tab filtering of unfinished records", async () => {
  const { store } = await setup();
  const first = record("pending");
  store.create(first); store.create({ ...record("success"), tabId: 2 });
  expect((await store.read({ action: "read", diagnosticId: first.diagnosticId,
    tabId: 1 }, workerId)).records).toHaveLength(1);
  expect((await store.read({ action: "read", diagnosticId: first.diagnosticId,
    tabId: 2 }, workerId)).records).toHaveLength(0);
});

it.each(["success", "error"] as const)(
  "does not evict other outcomes while new pending calls become %s", async (outcome) => {
    const { store, read } = await setup();
    const before = [record("success"), record("error")];
    for (const row of before) store.create(row);
    for (let index = 0; index < 80; index += 1) {
      const token = store.create(record("pending", Date.now() + index + 1));
      store.update(token, { callerOutcome: outcome });
    }
    const records = (await read()).records;
    const other = before.find((row) => row.callerOutcome !== outcome)!;
    expect(records.some((row) => row.diagnosticId === other.diagnosticId)).toBe(true);
    expect(records.filter((row) => row.callerOutcome === outcome)).toHaveLength(50);
    expect(records.some((row) => row.callerOutcome === "pending")).toBe(false);
  },
);

it("caps all three buckets independently while calls are still pending", async () => {
  const { store, read } = await setup();
  for (const outcome of ["success", "error", "pending"] as const) {
    for (let index = 0; index < 65; index += 1) store.create(record(outcome));
  }
  const result = await read();
  expect(result.count).toBe(150);
  expect(result.records).toHaveLength(150);
  for (const outcome of ["success", "error", "pending"]) {
    expect(result.records.filter((row) => row.callerOutcome === outcome)).toHaveLength(50);
  }
});

it("clears behind a delayed write without resurrecting old callbacks", async () => {
  const { store, read, mock, SCREENSHOT_LOG_KEY } = await setup();
  const original = mock.storage.local.set.getMockImplementation()!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  mock.storage.local.set.mockImplementationOnce(async (value) => {
    await gate; await original(value);
  });
  const token = store.create(record("pending"));
  await vi.advanceTimersByTimeAsync(0);
  const clearing = store.clear();
  await vi.advanceTimersByTimeAsync(0);
  store.update(token, { callerOutcome: "success" });
  release();
  expect(await clearing).toMatchObject({ cleared: true, count: 0 });
  expect((await read()).records).toEqual([]);
  expect((await mock.storage.local.get(SCREENSHOT_LOG_KEY))[SCREENSHOT_LOG_KEY])
    .toMatchObject({ records: [] });
});

it("reports unconfirmed clear when storage stalls and keeps memory bounded", async () => {
  const { store, read, mock, DIAGNOSTIC_IO_WAIT_MS } = await setup();
  mock.storage.local.set.mockImplementation(() => new Promise(() => {}));
  for (let index = 0; index < 120; index += 1) store.create(record("pending"));
  await vi.advanceTimersByTimeAsync(0);
  expect((await read()).records).toHaveLength(50);
  expect(mock.storage.local.set).toHaveBeenCalledTimes(1);
  const clear = expect(store.clear()).rejects.toThrow("not confirmed");
  await vi.advanceTimersByTimeAsync(DIAGNOSTIC_IO_WAIT_MS);
  await clear;
  expect(await read()).toMatchObject({ count: 0, pendingWrite: true });
});

it("bounds failed loading and ignores the late storage response after clear", async () => {
  const mock = createChromeMock(); vi.stubGlobal("chrome", mock);
  let release!: (value: Record<string, unknown>) => void;
  mock.storage.local.get.mockImplementationOnce(() => new Promise((resolve) => {
    release = resolve;
  }));
  const { ScreenshotStore, DIAGNOSTIC_IO_WAIT_MS, SCREENSHOT_LOG_KEY }
    = await import("../src/diagnostics/screenshot-store.js");
  const store = new ScreenshotStore();
  await vi.advanceTimersByTimeAsync(DIAGNOSTIC_IO_WAIT_MS);
  await store.ready();
  expect(await store.read({ action: "read" }, workerId))
    .toMatchObject({ storageError: "load_failed", storageStatus: "unavailable" });
  await store.clear();
  release({ [SCREENSHOT_LOG_KEY]: { version: 1, records: [record("success")] } });
  await vi.advanceTimersByTimeAsync(0);
  expect((await store.read({ action: "read" }, workerId)).records).toEqual([]);
});

it("rejects malformed persisted data without exposing it", async () => {
  const mock = createChromeMock();
  await mock.storage.local.set({ "mie.screenshotDiagnostics.v1": {
    version: 1, records: [{ ...record("success"), url: "https://private.test" }],
  } });
  const { store, read } = await setup(mock);
  expect(await read()).toMatchObject({ records: [], storageError: "load_failed" });
  await store.clear();
  expect(await read()).toMatchObject({ records: [], storageError: null });
});
