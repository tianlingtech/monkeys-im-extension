import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

const owner = "d8649b1e-c6f5-4e35-a93e-9e9012dac309";
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function setup(lastWindow = false) {
  const chromeMock = createChromeMock();
  vi.stubGlobal("chrome", chromeMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
  const all = [{ id: 1, windowId: 10 }, { id: 2, windowId: 10 },
    ...(lastWindow ? [] : [{ id: 9, windowId: 10 }])];
  chromeMock.tabs.query.mockImplementation(async () => all);
  chromeMock.tabs.get.mockImplementation(async (id: number) => ({ id, windowId: 10 }));
  chromeMock.tabs.create.mockResolvedValue({ id: 3, windowId: 10 });
  chromeMock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  const owners = await import("../src/tools/tab-ownership.js");
  await owners.setTabOwner(1, owner);
  const tabs = await import("../src/tools/tabs.js");
  await tabs.restoreManagedTabs();
  const audit = await import("../src/tools/tab-close-audit.js");
  return { mock: chromeMock, tabs, audit, all };
}

it("closes a healthy tab while an earlier native close is hung", async () => {
  const { mock, tabs } = await setup();
  const native = deferred<void>();
  mock.tabs.remove.mockImplementation(async (ids) => {
    if (ids.includes(1)) await native.promise;
  });
  const first = tabs.closeWithAudit([1], owner);
  await vi.advanceTimersByTimeAsync(0);
  let done = false;
  const second = tabs.closeWithAudit([2], owner).then(() => { done = true; });
  await vi.advanceTimersByTimeAsync(0);
  try {
    expect(mock.tabs.remove).toHaveBeenCalledWith([2]);
    expect(done).toBe(true);
  } finally {
    native.resolve();
    await Promise.all([first, second]);
  }
});

it("keeps timeout and late observed removal correlated after another close succeeds", async () => {
  const { mock, tabs, audit } = await setup();
  const native = deferred<void>();
  mock.tabs.remove.mockImplementation(async (ids) => {
    if (ids.includes(1)) await native.promise;
  });
  const first = tabs.closeWithAudit([1], owner, 1100);
  const failed = expect(first).rejects.toMatchObject({ code: "TIMEOUT" });
  await vi.advanceTimersByTimeAsync(101);
  await failed;
  await tabs.closeWithAudit([2], owner);
  expect(await audit.pendingCloseTabIds()).toContain(1);
  mock.tabs.onRemoved.emit(1, { windowId: 10, isWindowClosing: false });
  const records = await audit.closedTabRecords();
  expect(records.filter((item) => item.tabId === 1)).toMatchObject([
    { source: "mie", result: "failed", closerSessionId: owner,
      closedAt: expect.any(Number) },
  ]);
  native.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect((await audit.closedTabRecords()).find((item) => item.tabId === 1)?.result)
    .toBe("failed");
});

it("preserves a blank tab across overlapping in-flight closes", async () => {
  const { mock, tabs } = await setup(true);
  const native = deferred<void>();
  mock.tabs.remove.mockImplementation(async (ids) => {
    if (ids.includes(1)) await native.promise;
  });
  const first = tabs.closeWithAudit([1], owner);
  await vi.advanceTimersByTimeAsync(0);
  await tabs.closeWithAudit([2], owner);
  expect(mock.tabs.create).toHaveBeenCalledExactlyOnceWith({
    windowId: 10, url: "about:blank", active: false,
  });
  expect(mock.tabs.remove.mock.calls.flatMap(([ids]) => ids)).not.toContain(3);
  native.resolve();
  await first;
});

it("does not dispatch a late close after preparation times out", async () => {
  const { mock, tabs, all } = await setup();
  const snapshot = deferred<typeof all>();
  mock.tabs.query.mockReturnValueOnce(snapshot.promise);
  const first = tabs.closeWithAudit([1], owner, 1100);
  const failed = expect(first).rejects.toMatchObject({ code: "TIMEOUT" });
  await vi.advanceTimersByTimeAsync(101);
  await failed;
  await tabs.closeWithAudit([2], owner);
  snapshot.resolve(all);
  await vi.advanceTimersByTimeAsync(0);
  expect(mock.tabs.remove).toHaveBeenCalledExactlyOnceWith([2]);
  expect(mock.tabs.create).not.toHaveBeenCalled();
});

it("accepts actual removal events if Chrome's callback stays pending", async () => {
  const { mock, tabs, audit } = await setup();
  const native = deferred<void>();
  mock.tabs.remove.mockReturnValueOnce(native.promise);
  const first = tabs.closeWithAudit([1], owner);
  await vi.advanceTimersByTimeAsync(0);
  mock.tabs.onRemoved.emit(1, { windowId: 10, isWindowClosing: false });
  await first;
  expect(await audit.closedTabRecords()).toMatchObject([
    { result: "succeeded", closedAt: expect.any(Number), source: "mie" },
  ]);
  native.resolve();
});

it("does not send a second native close for the same pending tab", async () => {
  const { mock, tabs } = await setup();
  const native = deferred<void>();
  mock.tabs.remove.mockReturnValueOnce(native.promise);
  const first = tabs.closeWithAudit([1], owner);
  await vi.advanceTimersByTimeAsync(0);
  await expect(tabs.closeWithAudit([1], owner)).rejects.toThrow("already pending");
  expect(mock.tabs.remove).toHaveBeenCalledExactlyOnceWith([1]);
  native.resolve();
  await first;
});


it("counts tab selection against the caller budget and never closes afterward", async () => {
  const { mock, tabs, all } = await setup();
  const selection = deferred<typeof all>();
  mock.tabs.query.mockReturnValueOnce(selection.promise);
  const closing = tabs.tabsClose({ tabIds: [1] }, 1100);
  const failed = expect(closing).rejects.toMatchObject({ code: "TIMEOUT" });
  await vi.advanceTimersByTimeAsync(1200);
  selection.resolve(all);
  await failed;
  expect(mock.tabs.remove).not.toHaveBeenCalled();
  expect(mock.tabs.create).not.toHaveBeenCalled();
});
