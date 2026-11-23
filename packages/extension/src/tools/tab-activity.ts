import { z } from "zod";
import { setOperationActivity } from "./visual-feedback.js";

const TabSchema = z.object({ tabId: z.number().int().positive() });
const IDLE_MS = 3000;
const FEEDBACK_WAIT_MS = 100;
const MAX_LEASE_MS = 65_000;
const RELAY_TOKEN = "relay";
const RELAY_LEASE_MS = 2000;
const RELAY_REFRESH_MS = 1000;
interface Activity {
  calls: Map<string, number>;
  isAllowed: (tabId: number) => Promise<boolean>;
  recentUntil: number;
  timer?: ReturnType<typeof setTimeout>;
}
const activities = new Map<number, Activity>();
const updates = new Map<number, Promise<void>>();
let revision = 0;

function expiry(state: Activity): number {
  return [...state.calls.values()].reduce((latest, until) => Math.max(latest, until), 0);
}

function scheduleCleanup(tabId: number, state: Activity): void {
  clearTimeout(state.timer);
  const until = Math.max(expiry(state) + IDLE_MS, state.recentUntil);
  state.timer = setTimeout(() => {
    if (activities.get(tabId) === state) {
      activities.delete(tabId);
      updates.delete(tabId);
    }
  }, Math.max(1, until - Date.now()));
}

function refresh(tabId: number): Promise<void> {
  const previous = updates.get(tabId) ?? Promise.resolve();
  const next = previous.then(async () => {
    const state = activities.get(tabId);
    if (!state || !await state.isAllowed(tabId)) return;
    if (activities.get(tabId) !== state) return;
    revision = Math.max(Date.now() * 1000, revision + 1);
    await setOperationActivity(tabId, expiry(state), state.recentUntil, revision);
  }).catch((error: unknown) => {
    console.warn("Tab activity update failed.", error);
  }).finally(() => {
    if (updates.get(tabId) === next) updates.delete(tabId);
  });
  updates.set(tabId, next);
  return next;
}

async function briefly(update: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([update, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, FEEDBACK_WAIT_MS);
    })]);
  } finally { clearTimeout(timer); }
}

export async function withTabActivity<T>(
  tabId: number, timeoutMs: number | undefined, action: () => Promise<T>,
  isAllowed: (tabId: number) => Promise<boolean>,
): Promise<T> {
  const state = activities.get(tabId)
    ?? { calls: new Map(), recentUntil: 0, isAllowed };
  const token = crypto.randomUUID();
  const lease = Math.min((timeoutMs ?? 30_000) + 5000, MAX_LEASE_MS);
  state.calls.set(token, Date.now() + lease);
  activities.set(tabId, state);
  scheduleCleanup(tabId, state);
  await briefly(refresh(tabId));
  try {
    return await action();
  } finally {
    state.calls.delete(token);
    if (activities.get(tabId) === state) {
      state.recentUntil = Math.max(state.recentUntil, Date.now() + IDLE_MS);
      scheduleCleanup(tabId, state);
      await briefly(refresh(tabId));
    }
  }
}

// Relay scripts send bursts of CDP commands, so extend one shared lease and
// re-inject only when it is about to lapse instead of once per command.
export function touchRelayActivity(
  tabId: number, isAllowed: (tabId: number) => Promise<boolean>,
): void {
  const state = activities.get(tabId)
    ?? { calls: new Map(), recentUntil: 0, isAllowed };
  const now = Date.now();
  const previous = state.calls.get(RELAY_TOKEN) ?? 0;
  activities.set(tabId, state);
  if (previous - now > RELAY_REFRESH_MS) return;
  const until = now + RELAY_LEASE_MS;
  state.calls.set(RELAY_TOKEN, until);
  state.recentUntil = Math.max(state.recentUntil, until + IDLE_MS);
  scheduleCleanup(tabId, state);
  void refresh(tabId);
}

export async function withToolActivity<T>(
  tool: string, args: unknown, timeoutMs: number | undefined,
  action: () => Promise<T>, isAllowed: (tabId: number) => Promise<boolean>,
): Promise<T> {
  const target = TabSchema.safeParse(args);
  if (!target.success || tool === "observation_history"
    || tool === "screenshot_diagnostics" || tool === "graphics_diagnostics")
    return await action();
  return await withTabActivity(target.data.tabId, timeoutMs, action, isAllowed);
}

function refreshDocument(details: { tabId: number; frameId: number }): void {
  if (details.frameId === 0 && activities.has(details.tabId)) {
    void refresh(details.tabId);
  }
}
chrome.webNavigation.onCommitted.addListener(refreshDocument);
chrome.webNavigation.onDOMContentLoaded.addListener(refreshDocument);
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "complete" && activities.has(tabId)) void refresh(tabId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  clearTimeout(activities.get(tabId)?.timer);
  activities.delete(tabId);
  updates.delete(tabId);
});
