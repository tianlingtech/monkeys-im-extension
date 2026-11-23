import { beforeEach, expect, it, vi } from "vitest";

import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => vi.resetModules());

async function setup() {
  const chromeMock = createChromeMock();
  const groups = [{ id: 4, title: "mie managed", windowId: 1 }];
  const tabs = [
    { id: 8, groupId: 4, windowId: 1 },
    { id: 9, groupId: 4, windowId: 1 },
    { id: 10, groupId: -1, windowId: 1, openerTabId: 8 },
  ];
  chromeMock.tabGroups.query.mockImplementation(async ({ title }) =>
    groups.filter((group) => group.title === title));
  chromeMock.tabs.query.mockImplementation(async ({ groupId }) =>
    tabs.filter((tab) => tab.groupId === groupId).map((tab) => ({ ...tab })));
  chromeMock.tabs.get.mockImplementation(async (id) => {
    const tab = tabs.find((tab) => tab.id === id);
    if (!tab) throw new Error(`No tab with id: ${id}`);
    return { ...tab };
  });
  chromeMock.tabs.group.mockImplementation(async ({ tabIds }) => {
    tabs.find((tab) => tab.id === tabIds)!.groupId = 4;
    return 4;
  });
  vi.stubGlobal("chrome", chromeMock);
  const api = await import("../src/tools/tabs.js");
  const created = vi.fn();
  const removed = vi.fn();
  api.onManagedTabCreated(created);
  api.onManagedTabRemoved(removed);
  return { chromeMock, groups, tabs, api, created, removed };
}

it("restores an opener before the first popup without tabs_context", async () => {
  const { chromeMock, created } = await setup();
  chromeMock.webNavigation.onCreatedNavigationTarget.emit({
    tabId: 10, sourceTabId: 8,
  });
  await vi.waitFor(() => expect(created).toHaveBeenCalledWith(
    expect.objectContaining({ id: 10 }),
  ));
  expect(chromeMock.tabs.group).toHaveBeenCalledOnce();
});

it("releases an ungrouped tab and preserves other tabs", async () => {
  const { chromeMock, tabs, api, removed } = await setup();
  await api.tabsContext();
  const { debuggerManager } = await import("../src/debugger.js");
  await debuggerManager.ensureAttached(8);
  await debuggerManager.ensureAttached(9);
  tabs[0]!.groupId = -1;
  chromeMock.tabs.onUpdated.emit(8, { groupId: -1 }, tabs[0]!);
  await vi.waitFor(() => expect(removed).toHaveBeenCalledWith(
    8, { windowId: 1, isWindowClosing: false },
  ));
  expect(chromeMock.debugger.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 8 });
  expect(await debuggerManager.isAttached(9)).toBe(true);
  chromeMock.webNavigation.onCreatedNavigationTarget.emit({
    tabId: 10, sourceTabId: 8,
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(chromeMock.tabs.group).not.toHaveBeenCalled();
});

it("notifies re-entry exactly once and tracks group rename both ways", async () => {
  const { chromeMock, groups, tabs, api, created, removed } = await setup();
  await api.tabsContext();
  created.mockClear();
  tabs[2]!.groupId = 4;
  chromeMock.tabs.onUpdated.emit(10, { groupId: 4 }, tabs[2]!);
  await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(1));
  chromeMock.tabs.onUpdated.emit(10, { groupId: 4 }, tabs[2]!);
  await new Promise((resolve) => setImmediate(resolve));
  expect(created).toHaveBeenCalledTimes(1);
  groups[0]!.title = "ordinary";
  chromeMock.tabGroups.onUpdated.emit(groups[0]!);
  await vi.waitFor(() => expect(removed).toHaveBeenCalledTimes(3));
  groups[0]!.title = "mie managed";
  chromeMock.tabGroups.onUpdated.emit(groups[0]!);
  await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(4));
});

it("retries failed discovery instead of retaining an empty set", async () => {
  const { chromeMock, api } = await setup();
  chromeMock.tabGroups.query.mockRejectedValueOnce(new Error("Query unavailable."));
  await expect(api.tabsContext()).rejects.toThrow("Query unavailable.");
  await expect(api.tabsContext()).resolves.toMatchObject({
    tabs: [
      expect.objectContaining({ tabId: 8 }), expect.objectContaining({ tabId: 9 }),
    ],
  });
});

it("does not restore a tab closed while startup discovery is pending", async () => {
  const { chromeMock, tabs, api, created } = await setup();
  let resolveQuery!: (value: typeof tabs) => void;
  chromeMock.tabs.query.mockReturnValueOnce(new Promise((resolve) => {
    resolveQuery = resolve;
  }));
  const restoring = api.restoreManagedTabs();
  await vi.waitFor(() => expect(chromeMock.tabs.query).toHaveBeenCalledOnce());
  const oldSnapshot = tabs.map((tab) => ({ ...tab }));
  tabs.splice(0, 1);
  chromeMock.tabs.onRemoved.emit(8, { windowId: 1, isWindowClosing: false });
  resolveQuery(oldSnapshot);
  await restoring;
  chromeMock.webNavigation.onCreatedNavigationTarget.emit({
    tabId: 10, sourceTabId: 8,
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(created).not.toHaveBeenCalled();
  expect(chromeMock.tabs.group).not.toHaveBeenCalled();
});

it("releases a surviving native attachment after worker state restoration", async () => {
  const { chromeMock, tabs, api, removed } = await setup();
  await chromeMock.debugger.attach({ tabId: 8 });
  await api.restoreManagedTabs();
  tabs[0]!.groupId = -1;
  chromeMock.tabs.onUpdated.emit(8, { groupId: -1 }, tabs[0]!);
  await vi.waitFor(() => expect(removed).toHaveBeenCalledOnce());
  expect(chromeMock.debugger.detach).toHaveBeenCalledExactlyOnceWith({ tabId: 8 });
});

it("waits for native release before announcing re-entry", async () => {
  const { chromeMock, tabs, api, created, removed } = await setup();
  await api.restoreManagedTabs();
  const { debuggerManager } = await import("../src/debugger.js");
  await debuggerManager.ensureAttached(8);
  const realDetach = chromeMock.debugger.detach.getMockImplementation()!;
  let finishDetach!: () => void;
  chromeMock.debugger.detach.mockImplementation(async (target) => {
    await new Promise<void>((resolve) => { finishDetach = resolve; });
    await realDetach(target);
  });
  tabs[0]!.groupId = -1;
  chromeMock.tabs.onUpdated.emit(8, { groupId: -1 }, tabs[0]!);
  await vi.waitFor(() => expect(chromeMock.debugger.detach).toHaveBeenCalledOnce());
  tabs[0]!.groupId = 4;
  chromeMock.tabs.onUpdated.emit(8, { groupId: 4 }, tabs[0]!);
  expect(created).not.toHaveBeenCalled();
  finishDetach();
  await vi.waitFor(() => expect(created).toHaveBeenCalledOnce());
  expect(removed).toHaveBeenCalledOnce();
});

it("starts without a window and restores managed tabs when a window appears", async () => {
  const { chromeMock, api, created } = await setup();
  chromeMock.windows.getAll.mockResolvedValue([]);
  await expect(api.restoreManagedTabs()).resolves.toBeUndefined();
  expect(await api.tabsContext()).toEqual({ tabs: [], relayOwnerId: null, extensionVersion: "0.9.0" });
  expect(chromeMock.tabGroups.query).not.toHaveBeenCalled();
  chromeMock.windows.getAll.mockResolvedValue([{ id: 1 }]);
  chromeMock.windows.onCreated.emit({ id: 1 } as chrome.windows.Window);
  await vi.waitFor(() => expect(created).toHaveBeenCalledTimes(2));
  expect(await api.tabsContext()).toMatchObject({ tabs: [
    { tabId: 8 }, { tabId: 9 },
  ] });
});

it("handles the last window closing between window and group discovery", async () => {
  const { chromeMock, api } = await setup();
  chromeMock.windows.getAll.mockResolvedValueOnce([{ id: 1 }]).mockResolvedValue([]);
  chromeMock.tabGroups.query.mockRejectedValueOnce(new Error("No current window"));
  await expect(api.restoreManagedTabs()).resolves.toBeUndefined();
  expect(await api.tabsContext()).toEqual({ tabs: [], relayOwnerId: null, extensionVersion: "0.9.0" });
});

it("does not suppress group errors while a window remains", async () => {
  const { chromeMock, api } = await setup();
  chromeMock.tabGroups.query.mockRejectedValueOnce(new Error("No current window"));
  await expect(api.restoreManagedTabs()).rejects.toThrow("No current window");
  await expect(api.tabsContext()).resolves.toMatchObject({ tabs: [
    { tabId: 8 }, { tabId: 9 },
  ] });
});

it("reports invalid or failed window discovery instead of treating it as empty", async () => {
  const { chromeMock, api } = await setup();
  chromeMock.windows.getAll.mockRejectedValueOnce(new Error("Window query failed."));
  await expect(api.restoreManagedTabs()).rejects.toThrow("Window query failed.");
  chromeMock.windows.getAll.mockResolvedValueOnce([{ unexpected: true }] as never);
  await expect(api.restoreManagedTabs()).rejects.toThrow();
  expect(chromeMock.tabGroups.query).not.toHaveBeenCalled();
});

it("resamples if a window appears during the empty startup snapshot", async () => {
  const { chromeMock, api, created } = await setup();
  let finish!: (windows: { id: number }[]) => void;
  chromeMock.windows.getAll.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const restoring = api.restoreManagedTabs();
  await vi.waitFor(() => expect(chromeMock.windows.getAll).toHaveBeenCalledOnce());
  chromeMock.windows.onCreated.emit({ id: 1 } as chrome.windows.Window);
  finish([]);
  await restoring;
  expect(await api.tabsContext()).toMatchObject({ tabs: [{ tabId: 8 }, { tabId: 9 }] });
  expect(created).not.toHaveBeenCalled();
});

it("opens an unfocused window when the profile has none", async () => {
  const { chromeMock, tabs, api } = await setup();
  chromeMock.windows.getAll.mockResolvedValue([]);
  chromeMock.tabs.create.mockRejectedValueOnce(new Error("No current window"));
  const create = vi.fn(async () => {
    tabs.push({ id: 20, groupId: -1, windowId: 2 });
    return { id: 2, tabs: [{ id: 20, windowId: 2 }] };
  });
  Object.assign(chromeMock.windows, { create });
  await expect(api.createManagedTab({ url: "https://example.com/" }))
    .resolves.toMatchObject({ id: 20 });
  expect(create).toHaveBeenCalledWith({ focused: false, url: "https://example.com/" });
});

it("keeps the tab error when a window still exists", async () => {
  const { chromeMock, api } = await setup();
  chromeMock.tabs.create.mockRejectedValueOnce(new Error("No current window"));
  const create = vi.fn();
  Object.assign(chromeMock.windows, { create });
  await expect(api.createManagedTab({})).rejects.toThrow("No current window");
  expect(create).not.toHaveBeenCalled();
});

it("labels tabs from live and ended relay connections", async () => {
  const { chromeMock, tabs, api } = await setup();
  const relay = await import("../src/tools/relay-owner.js");
  chromeMock.tabs.create.mockImplementation(async () => {
    const tab = { id: 30 + tabs.length, groupId: -1, windowId: 1 };
    tabs.push(tab);
    return { ...tab };
  });
  const ended = relay.beginRelayOwner();
  const old = await api.createManagedTab({}, ended);
  relay.endRelayOwner();
  const live = relay.beginRelayOwner();
  const fresh = await api.createManagedTab({}, live);
  const context = await api.tabsContext() as {
    tabs: Array<{ tabId: number; ownerSessionId: string | null; ownerKind: string | null }>;
    relayOwnerId: string | null;
  };
  expect(context.relayOwnerId).toBe(live);
  expect(context.tabs.find((tab) => tab.tabId === old.id)).toMatchObject({
    ownerSessionId: ended, ownerKind: "relay" });
  expect(context.tabs.find((tab) => tab.tabId === fresh.id)).toMatchObject({
    ownerSessionId: live, ownerKind: "relay" });
  expect(context.tabs.find((tab) => tab.tabId === 8)).toMatchObject({ ownerKind: null });
});
