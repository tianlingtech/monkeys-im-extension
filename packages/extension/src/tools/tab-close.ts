import { ToolError } from "../errors.js";
import { redactCredentials } from "../observation/network-headers.js";
import { tabLifecycleStore } from "../diagnostics/tab-lifecycle.js";
import { preserveProfileWindow } from "./close-profile-guard.js";
import { beginClose, finishClose, pendingCloseTabIds } from "./tab-close-audit.js";

const CLOSE_LIMIT_MS = 10_000;
const RESPONSE_RESERVE_MS = 1000;
let preparation: Promise<unknown> = Promise.resolve();
const inFlight = new Map<number, { removed: Promise<void>; resolve: () => void }>();
interface Attempt {
  tabIds: number[];
  auditIds: string[];
  controller: AbortController;
  expires: number;
  stage: string;
  dispatched: boolean;
  nativeSettled: boolean;
  failed: boolean;
}

chrome.tabs.onRemoved.addListener((tabId) => {
  inFlight.get(tabId)?.resolve();
  inFlight.delete(tabId);
});

function timeout(attempt: Attempt): ToolError {
  attempt.controller.abort();
  return new ToolError("TIMEOUT", `Tab close timed out during ${attempt.stage}. ` +
    "An issued Chrome close may still complete. Check tabs_context with " +
    "includeClosed=true before retrying.");
}

function check(attempt: Attempt): void {
  if (Date.now() >= attempt.expires) throw timeout(attempt);
  attempt.controller.signal.throwIfAborted();
}

async function bounded<T>(attempt: Attempt, work: () => Promise<T>): Promise<T> {
  check(attempt);
  const remaining = attempt.expires - Date.now();
  if (remaining <= 0) throw timeout(attempt);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work(), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(timeout(attempt)), remaining);
    })]);
  } finally { clearTimeout(timer); }
}

function logFailure(attempt: Attempt, error: unknown, stage = attempt.stage) {
  const reason = error instanceof Error ? error.message : String(error);
  console.error("Tab close failed.", { stage, tabIds: attempt.tabIds,
    reason: redactCredentials(reason).slice(0, 500) });
}

function recordFailure(attempt: Attempt, error: unknown) {
  if (attempt.failed || !attempt.auditIds.length) return;
  attempt.failed = true;
  for (const tabId of attempt.tabIds)
    tabLifecycleStore.record({ event: "close_failed", tabId });
  logFailure(attempt, error);
  void finishClose(attempt.auditIds, false,
    attempt.dispatched && !attempt.nativeSettled).catch((auditError: unknown) =>
      logFailure(attempt, auditError, "audit failure"));
}

async function prepare(attempt: Attempt, sessionId?: string) {
  const signal = attempt.controller.signal;
  check(attempt);
  if (attempt.tabIds.some((id) => inFlight.has(id)))
    throw new ToolError("TOOL_ERROR", "A close for a requested tab is already pending.");
  try {
    attempt.stage = "saving close intent";
    attempt.auditIds = await beginClose(attempt.tabIds, sessionId);
    check(attempt);
    attempt.stage = "checking tabs";
    await Promise.all(attempt.tabIds.map((id) => chrome.tabs.get(id)));
    check(attempt);
    attempt.stage = "preserving profile window";
    const pending = await pendingCloseTabIds();
    check(attempt);
    await preserveProfileWindow([...new Set([...pending, ...inFlight.keys(),
      ...attempt.tabIds])], signal);
    check(attempt);
    return dispatch(attempt);
  } catch (error) {
    recordFailure(attempt, error);
    throw error;
  }
}

function dispatch(attempt: Attempt) {
  const entries = attempt.tabIds.map((id) => {
    let resolve!: () => void;
    const removed = new Promise<void>((done) => { resolve = done; });
    const entry = { removed, resolve };
    inFlight.set(id, entry);
    return { id, entry };
  });
  attempt.stage = "waiting for Chrome removal";
  attempt.dispatched = true;
  const native = Promise.resolve().then(() => {
    check(attempt);
    return chrome.tabs.remove(attempt.tabIds);
  });
  const settled = () => {
    attempt.nativeSettled = true;
    for (const { id, entry } of entries)
      if (inFlight.get(id) === entry) inFlight.delete(id);
  };
  void native.then(settled, (error: unknown) => {
    settled();
    logFailure(attempt, error, "Chrome removal rejected");
    if (attempt.failed) {
      void finishClose(attempt.auditIds, false).catch((auditError: unknown) =>
        logFailure(attempt, auditError, "late audit failure"));
    }
  });
  const observed = Promise.all(entries.map(({ entry }) => entry.removed));
  return { completion: Promise.race([native, observed]).then(() => undefined) };
}

export async function closeWithAudit(
  tabIds: number[], sessionId?: string, budgetMs = 30_000,
): Promise<void> {
  if (!tabIds.length) return;
  if (budgetMs <= RESPONSE_RESERVE_MS)
    throw new ToolError("TIMEOUT", "Tab close budget exhausted before dispatch.");
  const attempt: Attempt = { tabIds: [...new Set(tabIds)], auditIds: [],
    controller: new AbortController(), expires: Date.now() + Math.max(1,
      Math.min(CLOSE_LIMIT_MS, budgetMs - RESPONSE_RESERVE_MS)),
    stage: "waiting for close preparation", dispatched: false,
    nativeSettled: false, failed: false };
  for (const tabId of attempt.tabIds)
    tabLifecycleStore.record({ event: "close_requested", tabId });
  const ready = preparation.then(() => bounded(attempt, () => prepare(attempt, sessionId)));
  preparation = ready.then(() => undefined, () => undefined);
  try {
    await bounded(attempt, async () => {
      const { completion } = await ready;
      await completion;
      check(attempt);
      attempt.stage = "saving close result";
      await finishClose(attempt.auditIds, true);
    });
    for (const tabId of attempt.tabIds)
      tabLifecycleStore.record({ event: "close_succeeded", tabId });
  } catch (error) {
    attempt.controller.abort();
    if (!attempt.auditIds.length) logFailure(attempt, error);
    recordFailure(attempt, error);
    throw error;
  }
}
