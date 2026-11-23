import { z } from "zod";

import {
  TabsContextInputSchema, TabsCloseInputSchema,
  TabsCreateInputSchema,
} from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { observeManagedTab, observeManagedGroup, unmanagedTab, tabLifecycleStore }
  from "../diagnostics/tab-lifecycle.js";
import { ToolError, toToolError } from "../errors.js";

import { tabOwner, setTabOwner, clearTabOwner } from "./tab-ownership.js";
import { currentRelayOwner, relayOwnerIds } from "./relay-owner.js";
import { withTabActivity } from "./tab-activity.js";
import { captureBeforeNavigation } from "./capture-before-navigation.js";
import { closeWithAudit } from "./tab-close.js";
export { closeWithAudit } from "./tab-close.js";
import { navigate } from "./navigate.js";
import { closedTabRecords,
  recordTabRemoved } from "./tab-close-audit.js";

const MANAGED_GROUP_TITLE = "mie managed";
const managedTabIds = new Set<number>();
const managedTabs = new Map<number, chrome.tabs.Tab>();
let initialized = false;
let revision = 0;
let managedWork: Promise<unknown> = Promise.resolve();
const ManagedTabSchema = z.object({
  id: z.number().int().positive().optional(),
  windowId: z.number().int().optional(),
}).passthrough();
const ManagedGroupSchema = z.object({ id: z.number().int().nonnegative() });
const WindowListSchema = z.array(z.object({ id: z.number().int() }));
const trackingPopupIds = new Set<number>();
const canceledPopupIds = new Set<number>();
const createdListeners = new Set<(tab: chrome.tabs.Tab) => void>();
const removedListeners = new Set<
  (tabId: number, removeInfo: chrome.tabs.OnRemovedInfo) => void
>();

chrome.tabs.onCreated.addListener((tab) => {
  void trackManagedPopup(tab.id, tab.openerTabId);
});

chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
  void trackManagedPopup(details.tabId, details.sourceTabId);
});

async function trackManagedPopup(
  tabId: number | undefined,
  sourceTabId: number | undefined,
): Promise<void> {
  if (tabId === undefined || sourceTabId === undefined) return;
  try {
    await withManagedTabs(async () => {
      if (!managedTabIds.has(sourceTabId) || managedTabIds.has(tabId)) return;
      trackingPopupIds.add(tabId);
      try {
        const tab = await chrome.tabs.get(tabId);
        await addToManagedGroup(tab);
        if (!canceledPopupIds.has(tabId)) {
          await setTabOwner(tabId, (await tabOwner(sourceTabId)) ?? undefined);
          if (!canceledPopupIds.has(tabId)) rememberTab(tab);
          else await clearTabOwner(tabId);
        }
      } finally {
        trackingPopupIds.delete(tabId);
        canceledPopupIds.delete(tabId);
      }
    });
  } catch (error) {
    console.error("Managed popup tracking failed.", error);
  }
}

chrome.tabs.onRemoved.addListener((tabId, removeInfo) => {
  void recordTabRemoved(tabId, managedTabIds.has(tabId)).catch((error: unknown) => {
    console.error("Tab closure audit failed.", error);
  });
  revision += 1;
  managedTabs.delete(tabId);
  if (trackingPopupIds.has(tabId)) {
    canceledPopupIds.add(tabId);
  }
  if (!managedTabIds.delete(tabId)) {
    return;
  }
  for (const listener of removedListeners) {
    listener(tabId, removeInfo);
  }
});

export function onManagedTabCreated(
  listener: (tab: chrome.tabs.Tab) => void,
): () => void {
  createdListeners.add(listener);
  return () => createdListeners.delete(listener);
}

export function onManagedTabRemoved(
  listener: (tabId: number, removeInfo: chrome.tabs.OnRemovedInfo) => void,
): () => void {
  removedListeners.add(listener);
  return () => removedListeners.delete(listener);
}

function queueManagedWork<T>(work: () => Promise<T>): Promise<T> {
  const result = managedWork.then(work);
  managedWork = result.then(() => undefined, () => undefined);
  return result;
}

async function withManagedTabs<T>(work: () => Promise<T>): Promise<T> {
  return await queueManagedWork(async () => {
    if (!initialized) await reconcileManagedTabs();
    return await work();
  });
}

function rememberTab(tab: chrome.tabs.Tab, notify = true): void {
  if (tab.id === undefined) return;
  observeManagedTab(tab);
  managedTabs.set(tab.id, tab);
  if (managedTabIds.has(tab.id)) return;
  managedTabIds.add(tab.id);
  if (notify) {
    for (const listener of createdListeners) listener(tab);
  }
}

async function queryManagedTabs(): Promise<chrome.tabs.Tab[]> {
  if (await hasNoWindows()) return [];
  try {
    return await queryManagedTabsInWindows();
  } catch (error) {
    if (error instanceof Error && error.message === "No current window"
      && await hasNoWindows()) return [];
    throw error;
  }
}

async function hasNoWindows(): Promise<boolean> {
  return WindowListSchema.parse(await chrome.windows.getAll()).length === 0;
}

async function queryManagedTabsInWindows(): Promise<chrome.tabs.Tab[]> {
  const rawGroups = await chrome.tabGroups.query({ title: MANAGED_GROUP_TITLE });
  for (const group of rawGroups) observeManagedGroup(group);
  const groups = ManagedGroupSchema.array().parse(rawGroups);
  const tabs = (await Promise.all(groups.map(({ id }) =>
    chrome.tabs.query({ groupId: id }),
  ))).flat();
  ManagedTabSchema.array().parse(tabs);
  return tabs;
}

async function reconcileManagedTabs(): Promise<chrome.tabs.Tab[]> {
  let snapshotRevision: number;
  let tabs: chrome.tabs.Tab[];
  do {
    snapshotRevision = revision;
    tabs = await queryManagedTabs();
  } while (snapshotRevision !== revision);
  const currentIds = new Set(tabs.map((tab) => tab.id));
  for (const tabId of managedTabIds) {
    if (currentIds.has(tabId)) continue;
    await debuggerManager.release(tabId);
    const tab = managedTabs.get(tabId);
    unmanagedTab(tabId);
    managedTabIds.delete(tabId);
    managedTabs.delete(tabId);
    for (const listener of removedListeners) {
      listener(tabId, { windowId: tab?.windowId ?? -1, isWindowClosing: false });
    }
  }
  if (snapshotRevision !== revision) return await reconcileManagedTabs();
  for (const tab of tabs) rememberTab(tab, initialized);
  initialized = true;
  return tabs;
}

export async function restoreManagedTabs(): Promise<void> {
  await withManagedTabs(async () => undefined);
}

function scheduleManagedRefresh(): void {
  revision += 1;
  void queueManagedWork(reconcileManagedTabs).catch((error: unknown) => {
    console.error("Managed tab synchronization failed.", error);
  });
}

chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.groupId !== undefined) scheduleManagedRefresh();
});
chrome.tabGroups.onCreated.addListener(scheduleManagedRefresh);
chrome.tabGroups.onUpdated.addListener(scheduleManagedRefresh);
chrome.tabGroups.onRemoved.addListener(scheduleManagedRefresh);
chrome.windows.onCreated.addListener(scheduleManagedRefresh);
chrome.windows.onRemoved.addListener(scheduleManagedRefresh);

export async function tabsContext(
  input: z.infer<typeof TabsContextInputSchema> = {},
): Promise<Record<string, unknown>> {
  try {
    const tabs = await queueManagedWork(reconcileManagedTabs);
    const relayIds = await relayOwnerIds();
    const formatted = await Promise.all(tabs.map(async (tab) => {
      const ownerSessionId = tab.id === undefined ? null : await tabOwner(tab.id);
      const ownerKind = ownerSessionId === null ? null
        : relayIds.has(ownerSessionId) ? "relay" : "mcp";
      return { ...formatTab(tab)[0], ownerSessionId, ownerKind };
    }));
    return { tabs: formatted.filter((tab) => !input.mineOnly
      || tab.ownerSessionId === input.sessionId),
      relayOwnerId: currentRelayOwner(),
      extensionVersion: chrome.runtime.getManifest().version,
      ...(input.includeClosed ? { closedTabs: await closedTabRecords(
        input.mineOnly ? input.sessionId : undefined,
      ), ...(!input.mineOnly
        ? { lifecycleDiagnostics: await tabLifecycleStore.read() } : {}) } : {}) };
  } catch (error) {
    throw toToolError(error);
  }
}

export async function tabsCreate(
  input: z.infer<typeof TabsCreateInputSchema>, budgetMs = 30_000,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  try {
    const capture = input.captureNetwork || input.captureConsole;
    const tab = await createManagedTab({ active: false,
      url: capture ? "about:blank" : input.url ?? "about:blank" }, input.sessionId);
    const tabId = requireTabId(tab);
    try {
      return await withTabActivity(tabId, budgetMs, async () => {
        await captureBeforeNavigation(tabId, input);
        if (capture && input.url) {
          await navigate({ tabId, url: input.url, waitUntil: "load" },
            Math.max(1, budgetMs - (Date.now() - started)));
        }
        return { tabId, ownerSessionId: input.sessionId ?? null };
      }, isManagedTab);
    } catch (error) {
      return await removeAfterGroupFailure(tabId, error, input.sessionId);
    }
  } catch (error) {
    throw toToolError(error);
  }
}

export async function createManagedTab(
  createProperties: chrome.tabs.CreateProperties, sessionId?: string,
): Promise<chrome.tabs.Tab> {
  return await withManagedTabs(() => createManagedTabOnce(createProperties, sessionId));
}

async function createManagedTabOnce(
  createProperties: chrome.tabs.CreateProperties, sessionId?: string,
): Promise<chrome.tabs.Tab> {
  const tab = await createTabOrWindow({
    active: false,
    ...createProperties,
    url: createProperties.url ?? "about:blank",
  });
  const tabId = requireTabId(tab);
  try {
    await addToManagedGroup(tab);
    await setTabOwner(tabId, sessionId);
  } catch (error) {
    await removeAfterGroupFailure(tabId, error, sessionId);
  }
  rememberTab(tab);
  return tab;
}

// A profile started with --no-startup-window has no window to host the tab;
// open an unfocused one so the browser is not brought to the foreground.
async function createTabOrWindow(
  properties: chrome.tabs.CreateProperties,
): Promise<chrome.tabs.Tab> {
  try {
    return await chrome.tabs.create(properties);
  } catch (error) {
    if (properties.windowId !== undefined || !(error instanceof Error)
      || error.message !== "No current window" || !await hasNoWindows()) throw error;
  }
  const window = await chrome.windows.create({ focused: false, url: properties.url });
  const tab = window?.tabs?.[0];
  if (!tab) throw new ToolError("TOOL_ERROR", "Chrome did not return the new window tab.");
  return tab;
}

function requireTabId(tab: chrome.tabs.Tab): number {
  if (tab.id === undefined) {
    throw new ToolError("TOOL_ERROR", "Chrome did not return a tab id.");
  }
  return tab.id;
}

function formatTab(tab: chrome.tabs.Tab): Array<Record<string, unknown>> {
  if (tab.id === undefined) {
    return [];
  }
  return [
    {
      tabId: tab.id,
      url: tab.url ?? "",
      title: tab.title ?? "",
      active: tab.active,
    },
  ];
}

async function addToManagedGroup(tab: chrome.tabs.Tab): Promise<void> {
  if (tab.id === undefined) {
    throw new ToolError("TOOL_ERROR", "Chrome did not return a tab id.");
  }
  const groups = await chrome.tabGroups.query({
    title: MANAGED_GROUP_TITLE,
    windowId: tab.windowId,
  });
  const existing = groups[0];
  const groupId = await chrome.tabs.group({
    groupId: existing?.id,
    tabIds: tab.id,
  });
  if (!existing) {
    await chrome.tabGroups.update(groupId, { title: MANAGED_GROUP_TITLE });
  }
}

async function removeAfterGroupFailure(
  tabId: number,
  groupError: unknown,
  sessionId?: string,
): Promise<never> {
  try {
    await closeWithAudit([tabId], sessionId);
  } catch (removeError) {
    throw new ToolError(
      "TOOL_ERROR",
      "Tab grouping and orphan cleanup both failed.",
      { cause: new AggregateError([groupError, removeError]) },
    );
  }
  throw toToolError(groupError);
}

export async function tabsClose(
  input: z.infer<typeof TabsCloseInputSchema>, budgetMs = 30_000,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  try {
    const tabs = await queueManagedWork(reconcileManagedTabs);
    const owned = await Promise.all(tabs.map(async (tab) => ({
      id: tab.id!, owner: await tabOwner(tab.id!),
    })));
    const selected = input.mineOnly ? owned.filter((tab) =>
      tab.owner === input.sessionId && (!input.tabIds || input.tabIds.includes(tab.id)))
      .map((tab) => tab.id) : input.tabIds!;
    const unique = [...new Set(selected)];
    const found = await Promise.all(unique.map(async (tabId) =>
      await chrome.tabs.get(tabId).then(() => true, () => false)));
    const tabIds = unique.filter((_id, index) => found[index]);
    const missingTabIds = unique.filter((_id, index) => !found[index]);
    if (!tabIds.length && missingTabIds.length) {
      throw new ToolError("TAB_GONE", `Tabs ${missingTabIds.join(", ")} do not `
        + "exist in this profile; they may be closed or belong to another profile.");
    }
    await closeWithAudit(tabIds, input.sessionId, budgetMs - (Date.now() - started));
    return missingTabIds.length ? { closedTabIds: tabIds, missingTabIds,
      note: "missingTabIds do not exist in this profile; they may be closed or "
        + "belong to another profile." } : { closedTabIds: tabIds };
  } catch (error) {
    throw toToolError(error);
  }
}

export async function assertManagedTab(tabId: number): Promise<void> {
  const tabs = await queueManagedWork(reconcileManagedTabs);
  if (!tabs.some((tab) => tab.id === tabId)) {
    throw new ToolError("TOOL_ERROR", "The target tab is not managed by MIE.");
  }
}

export async function isManagedTab(tabId: number): Promise<boolean> {
  return (await queryManagedTabs()).some((tab) => tab.id === tabId);
}
