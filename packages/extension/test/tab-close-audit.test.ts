import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

const owner = "d8649b1e-c6f5-4e35-a93e-9e9012dac309";
const closer = "fe10e9a6-a9e5-4981-81a0-54d051d4383c";
beforeEach(() => { vi.resetModules(); vi.stubGlobal("chrome", createChromeMock()); });

async function setup() {
  const mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockResolvedValue([{ id: 1, windowId: 1 }]);
  mock.tabs.create.mockResolvedValue({ id: 3, windowId: 1 });
  const owners = await import("../src/tools/tab-ownership.js");
  await owners.setTabOwner(1, owner);
  const tabs = await import("../src/tools/tabs.js");
  await tabs.restoreManagedTabs();
  const audit = await import("../src/tools/tab-close-audit.js");
  return { mock, tabs, audit, owners };
}

it("separates the closer, creator, intent and observed removal", async () => {
  const { mock, tabs, audit, owners } = await setup();
  await tabs.tabsClose({ tabIds: [1, 1], sessionId: closer });
  expect(await audit.closedTabRecords()).toMatchObject([{ tabId: 1,
    ownerSessionId: owner, closerSessionId: closer, source: "mie",
    result: "succeeded", closedAt: null }]);
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  expect(await audit.closedTabRecords()).toMatchObject([{ closedAt: expect.any(Number) }]);
  expect(await owners.tabOwner(1)).toBeNull();
  expect(mock.tabs.remove).toHaveBeenCalledExactlyOnceWith([1]);
  expect((await tabs.tabsContext({ mineOnly: true, sessionId: closer,
    includeClosed: true })).closedTabs).toEqual([]);
});

it("records externally closed managed tabs before clearing ownership", async () => {
  const { mock, audit } = await setup();
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  expect(await audit.closedTabRecords(owner)).toMatchObject([{ source: "unknown/external",
    ownerSessionId: owner, closerSessionId: null, requestedAt: null, result: null,
    closedAt: expect.any(Number) }]);
});

it("does not convert a failed close into a successful or observed removal", async () => {
  const { mock, tabs, audit } = await setup();
  mock.tabs.remove.mockRejectedValueOnce(new Error("Remove rejected."));
  await expect(tabs.tabsClose({ tabIds: [1], sessionId: closer }))
    .rejects.toThrow("Remove rejected.");
  expect(await audit.closedTabRecords()).toMatchObject([{ result: "failed", closedAt: null }]);
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  const records = await audit.closedTabRecords();
  expect(records).toHaveLength(2);
  expect(records[0]).toMatchObject({ source: "unknown/external", result: null });
  expect(records[1]).toMatchObject({ result: "failed", closedAt: null });
});

it("preserves real partial batch events even when remove rejects", async () => {
  const { mock, tabs, audit } = await setup();
  mock.tabs.remove.mockImplementationOnce(async () => {
    mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
    throw new Error("Batch failed.");
  });
  await expect(tabs.tabsClose({ tabIds: [1, 2], sessionId: closer })).rejects.toThrow();
  expect(await audit.closedTabRecords()).toMatchObject([
    { tabId: 1, result: "failed", closedAt: expect.any(Number) },
    { tabId: 2, result: "failed", closedAt: null },
  ]);
});

it("bounds storage, survives worker reload and expires without leaking URLs", async () => {
  const { audit } = await setup();
  await audit.beginClose(Array.from({ length: 105 }, (_, index) => index + 1), closer);
  expect(await audit.closedTabRecords()).toHaveLength(100);
  vi.resetModules();
  const restored = await import("../src/tools/tab-close-audit.js");
  const current = await restored.closedTabRecords();
  expect(current).toHaveLength(100);
  expect(current[0]).not.toHaveProperty("url");
  vi.useFakeTimers();
  try {
    vi.advanceTimersByTime(restored.AUDIT_TTL_MS + 1);
    expect(await restored.closedTabRecords()).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it("rejects invalid storage and does not close if the intent cannot be saved", async () => {
  const { mock, tabs } = await setup();
  mock.storage.session.set.mockRejectedValueOnce(new Error("Storage failed."));
  await expect(tabs.tabsClose({ tabIds: [1], sessionId: closer }))
    .rejects.toThrow("Storage failed.");
  expect(mock.tabs.remove).not.toHaveBeenCalled();
});

it.each([false, true])("correlates 101 removals beyond history capacity, late=%s", async (late) => {
  const { audit } = await setup();
  const tabIds = Array.from({ length: 101 }, (_, index) => index + 1);
  const ids = await audit.beginClose(tabIds, closer);
  if (late) {
    await audit.finishClose(ids, true);
    vi.resetModules();
  }
  const restored = await import("../src/tools/tab-close-audit.js");
  for (const tabId of tabIds) await restored.recordTabRemoved(tabId, true);
  if (!late) await restored.finishClose(ids, true);
  const current = await restored.closedTabRecords();
  expect(current).toHaveLength(100);
  for (const record of current) {
    expect(record).toMatchObject({ source: "mie", closerSessionId: closer,
      result: "succeeded", closedAt: expect.any(Number) });
  }
});

it("refuses excess pending intents before any close and validates persisted state", async () => {
  const { audit, mock } = await setup();
  await expect(audit.beginClose(Array.from({ length: audit.AUDIT_PENDING_CAPACITY + 1 },
    (_, index) => index + 1), closer)).rejects.toThrow("limit exceeded");
  expect(mock.tabs.remove).not.toHaveBeenCalled();
  await mock.storage.session.set({ "mie.tab-close-audit": { history: [], pending: "bad" } });
  await expect(audit.closedTabRecords()).rejects.toThrow();
});
