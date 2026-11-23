import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => { vi.resetModules(); });

async function setup() {
  const mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  const store = await import("../src/diagnostics/tab-lifecycle-store.js");
  return { mock, ...store };
}

it("bounds persisted records, read output and retention across store restart", async () => {
  const { mock, TabLifecycleStore, TAB_LIFECYCLE_KEY, LIFECYCLE_RETENTION_MS } = await setup();
  const store = new TabLifecycleStore();
  for (let id = 1; id <= 210; id += 1) store.record({ event: "close_requested", tabId: id });
  await vi.waitFor(async () => expect((await store.read()).storageStatus).toBe("saved"));
  const saved = (await mock.storage.local.get(TAB_LIFECYCLE_KEY))[TAB_LIFECYCLE_KEY];
  expect(saved.records).toHaveLength(200);
  expect((await store.read()).records).toHaveLength(50);
  const restart = new TabLifecycleStore();
  await vi.waitFor(async () => expect((await restart.read()).storageStatus).toBe("saved"));
  expect((await restart.read()).records.some(row => row.tabId === 210)).toBe(true);
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(LIFECYCLE_RETENTION_MS + 1);
    expect((await restart.read()).records).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it("records managed metadata and actual removal without URL, title or arbitrary fields", async () => {
  const { mock, TAB_LIFECYCLE_KEY } = await setup();
  const life = await import("../src/diagnostics/tab-lifecycle.js");
  life.observeManagedTab({ id: 7, windowId: 3, groupId: 4,
    url: "https://PRIVATE_URL/?token=PRIVATE_TOKEN", title: "PRIVATE_TITLE",
    active: true, status: "complete" });
  mock.tabs.onUpdated.emit(7, { status: "loading" }, {
    id: 7, windowId: 3, groupId: 4, status: "loading", url: "chrome://newtab/",
  } as chrome.tabs.Tab);
  mock.tabs.onRemoved.emit(7, { windowId: 3, isWindowClosing: true });
  mock.windows.onRemoved.emit(3);
  const store = life.tabLifecycleStore;
  await vi.waitFor(async () => expect((await store.read()).storageStatus).toBe("saved"));
  const rows = (await store.read()).records;
  expect(rows).toContainEqual(expect.objectContaining({ event: "tab_removed",
    tabId: 7, windowId: 3, isWindowClosing: true }));
  expect(rows.find(row => row.event === "tab_removed")).not.toHaveProperty("active");
  expect(rows).toContainEqual(expect.objectContaining({ event: "tab_state", blank: true }));
  expect(rows).toContainEqual(expect.objectContaining({ event: "window_removed" }));
  const serialized = JSON.stringify(await mock.storage.local.get(TAB_LIFECYCLE_KEY));
  expect(serialized).not.toContain("PRIVATE");
  expect(serialized).not.toContain("chrome://");
  expect(serialized).not.toContain('"url"');
  expect(serialized).not.toContain('"title"');
});

it("deduplicates unchanged snapshots and ignores unrelated tab removals", async () => {
  const { mock } = await setup();
  const life = await import("../src/diagnostics/tab-lifecycle.js");
  const tab = { id: 1, windowId: 2, groupId: 3 };
  life.observeManagedTab(tab);
  life.observeManagedTab(tab);
  mock.tabs.onRemoved.emit(99, { windowId: 5, isWindowClosing: false });
  const rows = (await life.tabLifecycleStore.read()).records;
  expect(rows.filter(row => row.event === "tab_state")).toHaveLength(1);
  expect(rows.some(row => row.tabId === 99)).toBe(false);
});

it("does not echo rejected payloads or storage failures", async () => {
  const { mock, TabLifecycleStore } = await setup();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const store = new TabLifecycleStore();
    store.record({ event: "tab_state", url: "PRIVATE_URL" });
    expect((await store.read()).storageError).toBe("record_failed");
    mock.storage.local.set.mockRejectedValue(new Error("PRIVATE_STORAGE_ERROR"));
    const failing = new TabLifecycleStore();
    await vi.waitFor(async () => expect((await failing.read()).storageError)
      .toBe("write_failed"));
    expect(JSON.stringify(await store.read())).not.toContain("PRIVATE");
    expect(JSON.stringify(warning.mock.calls)).not.toContain("PRIVATE");
  } finally { warning.mockRestore(); }
});

it("refuses to overwrite malformed stored history and reports load failure", async () => {
  const { mock, TabLifecycleStore, TAB_LIFECYCLE_KEY } = await setup();
  await mock.storage.local.set({ [TAB_LIFECYCLE_KEY]: { records: "PRIVATE_BAD_DATA" } });
  mock.storage.local.set.mockClear();
  const store = new TabLifecycleStore();
  expect((await store.read()).storageError).toBe("load_failed");
  expect(mock.storage.local.set).not.toHaveBeenCalled();
  expect(JSON.stringify(await store.read())).not.toContain("PRIVATE_BAD_DATA");
});

it("retries a transient write failure only after a new lifecycle event", async () => {
  const { mock, TabLifecycleStore } = await setup();
  mock.storage.local.set.mockRejectedValueOnce(new Error("Temporary write failure."));
  const store = new TabLifecycleStore();
  await vi.waitFor(async () => expect((await store.read()).storageError)
    .toBe("write_failed"));
  expect(mock.storage.local.set).toHaveBeenCalledTimes(1);
  store.record({ event: "close_requested", tabId: 1 });
  await vi.waitFor(async () => expect((await store.read()).storageStatus).toBe("saved"));
  expect((await store.read()).records.some(row => row.tabId === 1)).toBe(true);
});

it("keeps hung writes pending without starting overlapping stale writes", async () => {
  const { mock, TabLifecycleStore } = await setup();
  let finish!: () => void;
  mock.storage.local.set.mockImplementationOnce(async () =>
    await new Promise<void>(resolve => { finish = resolve; }));
  const store = new TabLifecycleStore();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  store.record({ event: "close_requested", tabId: 2 });
  expect((await store.read()).storageStatus).toBe("pending");
  expect(mock.storage.local.set).toHaveBeenCalledTimes(1);
  finish();
  await vi.waitFor(async () => expect((await store.read()).storageStatus).toBe("saved"));
  expect(mock.storage.local.set).toHaveBeenCalledTimes(2);
});
