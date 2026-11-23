import { LifecycleFieldsSchema, TabLifecycleStore } from "./tab-lifecycle-store.js";

export const tabLifecycleStore = new TabLifecycleStore();
const tabs = new Map<number, ReturnType<typeof LifecycleFieldsSchema.parse>>();
const windows = new Set<number>();
const groups = new Map<number, string>();

function metadata(tab: Partial<chrome.tabs.Tab>, managed: boolean) {
  return LifecycleFieldsSchema.safeParse({ event: "tab_state", tabId: tab.id,
    windowId: tab.windowId, groupId: tab.groupId, openerTabId: tab.openerTabId,
    active: tab.active, pinned: tab.pinned, discarded: tab.discarded,
    frozen: tab.frozen, status: tab.status, managed,
    blank: tab.url === undefined ? undefined
      : ["about:blank", "chrome://newtab/", "chrome://new-tab-page/"].includes(tab.url),
  });
}

export function observeManagedTab(tab: Partial<chrome.tabs.Tab>, managed = true): void {
  if (tab.id === undefined) return;
  const parsed = metadata(tab, managed);
  if (!parsed.success) { tabLifecycleStore.record(null); return; }
  const next = parsed.data;
  if (JSON.stringify(tabs.get(tab.id)) === JSON.stringify(next)) return;
  tabs.set(tab.id, next);
  if (tab.windowId !== undefined) windows.add(tab.windowId);
  tabLifecycleStore.record(next);
}

export function unmanagedTab(tabId: number): void {
  if (!tabs.has(tabId)) return;
  tabLifecycleStore.record({ event: "tab_unmanaged", tabId, managed: false });
  tabs.delete(tabId);
}

chrome.tabs.onCreated.addListener(tab => {
  if (tab.openerTabId !== undefined && tabs.has(tab.openerTabId)) {
    observeManagedTab(tab, false);
  }
});
chrome.tabs.onUpdated.addListener((_id, _change, tab) => {
  if (!tab) return;
  const previous = tab.id === undefined ? undefined : tabs.get(tab.id);
  if (previous) observeManagedTab(tab, previous.managed ?? false);
});
chrome.tabs.onRemoved.addListener((tabId, info) => {
  const previous = tabs.get(tabId);
  if (!previous) return;
  tabLifecycleStore.record({ event: "tab_removed", tabId,
    windowId: info.windowId, isWindowClosing: info.isWindowClosing });
  tabs.delete(tabId);
});

export function observeManagedGroup(group: chrome.tabGroups.TabGroup): void {
  const managed = group.title === "mie managed";
  if (!managed && !groups.has(group.id)) return;
  const fields = { event: "group_state", groupId: group.id,
    windowId: group.windowId, managed, collapsed: group.collapsed, shared: group.shared };
  const signature = JSON.stringify(fields);
  if (groups.get(group.id) === signature) return;
  tabLifecycleStore.record(fields);
  if (managed) groups.set(group.id, signature);
  else groups.delete(group.id);
}
chrome.tabGroups.onCreated.addListener(observeManagedGroup);
chrome.tabGroups.onUpdated.addListener(observeManagedGroup);
chrome.tabGroups.onRemoved.addListener(group => {
  if (!groups.has(group.id) && group.title !== "mie managed") return;
  tabLifecycleStore.record({ event: "group_removed", groupId: group.id,
    windowId: group.windowId });
  groups.delete(group.id);
});
chrome.windows.onRemoved.addListener(windowId => {
  if (!windows.has(windowId)) return;
  tabLifecycleStore.record({ event: "window_removed", windowId });
  windows.delete(windowId);
});
chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined || !tabs.has(source.tabId)) return;
  tabLifecycleStore.record({ event: "debugger_detached", tabId: source.tabId,
    detachReason: reason === "target_closed" || reason === "canceled_by_user"
      ? reason : "other" });
});
