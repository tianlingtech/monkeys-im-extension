import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

const sessionId = "d8649b1e-c6f5-4e35-a93e-9e9012dac309";
beforeEach(() => { vi.resetModules(); });

async function setup(extraTabs: chrome.tabs.Tab[] = []) {
  const mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  const managed = [{ id: 1, windowId: 10 }];
  mock.tabGroups.query.mockResolvedValue([{ id: 4 }]);
  mock.tabs.query.mockImplementation(async (query) =>
    query.groupId === undefined ? [...managed, ...extraTabs] : managed);
  mock.tabs.create.mockResolvedValue({ id: 2, windowId: 10 });
  const owners = await import("../src/tools/tab-ownership.js");
  await owners.setTabOwner(1, sessionId);
  const tabs = await import("../src/tools/tabs.js");
  const audit = await import("../src/tools/tab-close-audit.js");
  return { mock, tabs, audit, owners };
}

it.each([false, true])("preserves the final window before close, mineOnly=%s", async (
  mineOnly,
) => {
  const { mock, tabs, owners, audit } = await setup();
  mock.tabs.remove.mockImplementation(async () => {
    expect(mock.tabs.create).toHaveBeenCalledExactlyOnceWith({
      windowId: 10, url: "about:blank", active: false,
    });
  });
  expect(await tabs.tabsClose(mineOnly ? { mineOnly, sessionId }
    : { tabIds: [1], sessionId })).toEqual({ closedTabIds: [1] });
  expect(mock.tabs.group).not.toHaveBeenCalled();
  expect(await owners.tabOwner(2)).toBeNull();
  expect(await audit.closedTabRecords()).toMatchObject([
    { tabId: 1, result: "succeeded" },
  ]);
});

it.each([10, 20])("does not create a tab when another survives in window %s", async (
  windowId,
) => {
  const { mock, tabs } = await setup([{ id: 3, windowId } as chrome.tabs.Tab]);
  await tabs.tabsClose({ tabIds: [1] });
  expect(mock.tabs.create).not.toHaveBeenCalled();
  expect(mock.tabs.remove).toHaveBeenCalledExactlyOnceWith([1]);
});

it("preserves one window when a batch closes tabs across all windows", async () => {
  const { mock, tabs } = await setup([{ id: 3, windowId: 20 } as chrome.tabs.Tab]);
  await tabs.tabsClose({ tabIds: [1, 3] });
  expect(mock.tabs.create).toHaveBeenCalledOnce();
  expect(mock.tabs.remove).toHaveBeenCalledExactlyOnceWith([1, 3]);
});

it("does not create a tab for an empty owned selection", async () => {
  const { mock, tabs } = await setup();
  await tabs.tabsClose({ mineOnly: true,
    sessionId: "fe10e9a6-a9e5-4981-81a0-54d051d4383c" });
  expect(mock.tabs.create).not.toHaveBeenCalled();
  expect(mock.tabs.remove).not.toHaveBeenCalled();
});

it("refuses closure if the replacement cannot be created", async () => {
  const { mock, tabs, audit } = await setup();
  mock.tabs.create.mockRejectedValueOnce(new Error("Window disappeared."));
  await expect(tabs.tabsClose({ tabIds: [1] })).rejects.toThrow("Window disappeared.");
  expect(mock.tabs.remove).not.toHaveBeenCalled();
  expect(await audit.closedTabRecords()).toMatchObject([
    { result: "failed", closedAt: null },
  ]);
});

it("fails closed if the browser tab snapshot is malformed", async () => {
  const { mock, tabs } = await setup();
  mock.tabs.query.mockImplementation(async (query) => query.groupId === undefined
    ? [{ id: 1 }] : [{ id: 1, windowId: 10 }]);
  await expect(tabs.tabsClose({ tabIds: [1] })).rejects.toThrow();
  expect(mock.tabs.create).not.toHaveBeenCalled();
  expect(mock.tabs.remove).not.toHaveBeenCalled();
});

it("closes found tabs and reports tabs missing from this profile", async () => {
  const { mock, tabs } = await setup([{ id: 3, windowId: 10 } as chrome.tabs.Tab]);
  mock.tabs.get.mockImplementation(async (id: number) => {
    if (id === 9) throw new Error("No tab with id: 9.");
    return { id, windowId: 10 };
  });
  expect(await tabs.tabsClose({ tabIds: [9, 1] })).toMatchObject({
    closedTabIds: [1], missingTabIds: [9],
  });
  expect(mock.tabs.remove).toHaveBeenCalledExactlyOnceWith([1]);
});

it("explains a batch where no tab exists in this profile", async () => {
  const { mock, tabs } = await setup();
  mock.tabs.get.mockRejectedValue(new Error("No tab with id: 9."));
  await expect(tabs.tabsClose({ tabIds: [9] })).rejects.toMatchObject({
    code: "TAB_GONE", message: expect.stringContaining("another profile"),
  });
  expect(mock.tabs.remove).not.toHaveBeenCalled();
});
