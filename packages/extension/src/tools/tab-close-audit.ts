import { z } from "zod";
import { ToolError } from "../errors.js";
import { clearTabOwner, tabOwner } from "./tab-ownership.js";

const STORAGE_KEY = "mie.tab-close-audit";
export const AUDIT_CAPACITY = 100;
export const AUDIT_PENDING_CAPACITY = 10_000;
export const AUDIT_TTL_MS = 24 * 60 * 60 * 1000;
const RecordSchema = z.object({
  auditId: z.string().uuid(), tabId: z.number().int().positive(),
  ownerSessionId: z.string().uuid().nullable(),
  closerSessionId: z.string().uuid().nullable(),
  source: z.enum(["mie", "unknown/external"]),
  requestedAt: z.number().nullable(), finishedAt: z.number().nullable(),
  result: z.enum(["requested", "succeeded", "failed"]).nullable(),
  closedAt: z.number().nullable(),
}).strict();
const StateSchema = z.object({
  history: z.array(RecordSchema).max(AUDIT_CAPACITY),
  pending: z.array(RecordSchema).max(AUDIT_PENDING_CAPACITY),
}).strict();
type AuditRecord = z.infer<typeof RecordSchema>;
type AuditState = z.infer<typeof StateSchema>;
let work: Promise<unknown> = Promise.resolve();

function queue<T>(operation: () => Promise<T>): Promise<T> {
  const result = work.then(operation);
  work = result.then(() => undefined, () => undefined);
  return result;
}

async function state(): Promise<AuditState> {
  const stored = await chrome.storage.session.get(STORAGE_KEY);
  const parsed = StateSchema.parse(stored[STORAGE_KEY] ?? { history: [], pending: [] });
  const current = (record: AuditRecord) =>
    (record.requestedAt ?? record.closedAt ?? 0) > Date.now() - AUDIT_TTL_MS;
  return { history: parsed.history.filter(current), pending: parsed.pending.filter(current) };
}

async function save(next: AuditState): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEY]: {
    history: next.history.slice(-AUDIT_CAPACITY), pending: next.pending,
  } });
}

export async function beginClose(tabIds: number[], sessionId?: string) {
  return await queue(async () => {
    const previous = await state();
    if (previous.pending.length + tabIds.length > AUDIT_PENDING_CAPACITY) {
      throw new ToolError("TOOL_ERROR", "Pending tab closure audit limit exceeded.");
    }
    const added = await Promise.all(tabIds.map(async (tabId): Promise<AuditRecord> => ({
      auditId: crypto.randomUUID(), tabId, ownerSessionId: await tabOwner(tabId),
      closerSessionId: sessionId ?? null, source: "mie", requestedAt: Date.now(),
      finishedAt: null, result: "requested", closedAt: null,
    })));
    await save({ history: [...previous.history, ...added],
      pending: [...previous.pending, ...added] });
    return added.map((record) => record.auditId);
  });
}

export async function finishClose(
  ids: string[], succeeded: boolean, retainPending = false,
): Promise<void> {
  await queue(async () => {
    const previous = await state();
    const update = (record: AuditRecord): AuditRecord => ids.includes(record.auditId)
      ? { ...record, result: succeeded ? "succeeded" : "failed", finishedAt: record.finishedAt ?? Date.now() }
      : record;
    await save({ history: previous.history.map(update),
      pending: previous.pending.map(update).filter((record) =>
        !ids.includes(record.auditId) || record.result === "requested"
        || ((record.result === "succeeded" || retainPending)
          && record.closedAt === null)) });
  });
}

export async function recordTabRemoved(tabId: number, managed: boolean): Promise<void> {
  const closedAt = Date.now();
  await queue(async () => {
    try {
      const previous = await state();
      const pending = previous.pending.filter((record) => record.tabId === tabId
        && record.closedAt === null).at(-1);
      const ownerSessionId = await tabOwner(tabId);
      if (!pending && !managed && ownerSessionId === null) return;
      const removed: AuditRecord = pending ? { ...pending, closedAt } : {
        auditId: crypto.randomUUID(), tabId, ownerSessionId, closerSessionId: null,
        source: "unknown/external", requestedAt: null, finishedAt: null,
        result: null, closedAt,
      };
      await save({ history: [...previous.history.filter((record) =>
        record.auditId !== removed.auditId), removed],
      pending: previous.pending.flatMap((record) => record.auditId !== removed.auditId
        ? [record] : record.result === "requested" ? [removed] : []) });
    } finally {
      await clearTabOwner(tabId);
    }
  });
}

export async function closedTabRecords(sessionId?: string): Promise<AuditRecord[]> {
  return await queue(async () => {
    const current = await state();
    await save(current);
    return current.history.filter((record) => sessionId === undefined
      || record.ownerSessionId === sessionId).reverse();
  });
}

export async function pendingCloseTabIds(): Promise<number[]> {
  return await queue(async () => (await state()).pending
    .filter((record) => record.closedAt === null).map((record) => record.tabId));
}
