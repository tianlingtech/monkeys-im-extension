import { z } from "zod";
import { HISTORY_MAX_RECORDS } from "@mie/tool-defs/schemas";

import { FIELD_LIMIT, networkSummary,
  type ConsoleEntry, type NetworkEntry } from "./events.js";
import { redactJson } from "./json-redaction.js";
import { isSensitiveField, isSensitiveName, REDACTED } from "./network-headers.js";

const Field = z.string().max(FIELD_LIMIT);
const Time = z.number().int().nonnegative();
const Source = z.object({
  sessionId: Field.min(1), targetId: Field.min(1),
  targetType: z.enum(["iframe", "worker", "service_worker"]),
  parentSessionId: Field.min(1).nullable(),
}).strict().optional();
const Console = z.object({
  level: Field, text: Field, url: Field, receivedAt: Time, source: Source,
}).strict();
const Network = z.object({
  requestId: Field.min(1), method: Field, url: Field, type: Field, receivedAt: Time,
  state: z.enum(["pending", "redirected", "finished", "failed"]),
  status: z.number().optional(), mimeType: Field.optional(),
  errorText: Field.optional(), durationMs: z.number().min(0).optional(),
  source: Source,
}).strict();
const Base = z.object({
  id: z.string().uuid(), captureId: z.string().uuid(),
  tabId: z.number().int().positive(), capturedAt: Time,
});
export const HistoryRecordSchema = z.discriminatedUnion("kind", [
  Base.extend({ kind: z.literal("console"), entry: Console }).strict(),
  Base.extend({ kind: z.literal("network"), entry: Network }).strict(),
]).refine((value) => JSON.stringify(value).length <= 40_000,
  "History record exceeds the output budget.");
export type HistoryRecord = z.infer<typeof HistoryRecordSchema>;
export const HistoryDataSchema = z.object({
  version: z.literal(1), enabled: z.boolean(),
  dropped: z.number().int().nonnegative(),
  records: z.array(HistoryRecordSchema).max(HISTORY_MAX_RECORDS),
}).strict().refine((value) => new Set(value.records.map((r) => r.id)).size ===
  value.records.length, "History record IDs must be unique.");
export type HistoryData = z.infer<typeof HistoryDataSchema>;

export function historyRecord(
  captureId: string, tabId: number, kind: "console" | "network",
  entry: ConsoleEntry | NetworkEntry,
): HistoryRecord {
  const value = { id: crypto.randomUUID(), captureId, tabId, kind,
    capturedAt: Date.now(), entry: kind === "network"
      ? networkSummary(entry as NetworkEntry) : entry };
  return HistoryRecordSchema.parse(sanitizeRecord(HistoryRecordSchema.parse(value)));
}

export function sanitizeRecord(record: HistoryRecord): HistoryRecord {
  const entry = record.entry;
  const source = entry.source ? { source: {
    ...entry.source, sessionId: safeText(entry.source.sessionId),
    targetId: safeText(entry.source.targetId),
    parentSessionId: entry.source.parentSessionId === null ? null
      : safeText(entry.source.parentSessionId),
  } } : {};
  if (record.kind === "console") {
    return { ...record, entry: { ...record.entry, ...source, url: safeUrl(entry.url),
      text: safeText(record.entry.text), level: safeText(record.entry.level) } };
  }
  return { ...record, entry: { ...record.entry, ...source, url: safeUrl(entry.url),
    requestId: safeText(record.entry.requestId), method: safeText(record.entry.method),
    type: safeText(record.entry.type),
    ...(record.entry.mimeType === undefined ? {} : {
      mimeType: safeText(record.entry.mimeType),
    }),
    ...(record.entry.errorText === undefined ? {} : {
      errorText: safeText(record.entry.errorText),
    }) } };
}

function safeUrl(value: string): string {
  if (!value) return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return `${url.protocol}[omitted]`.slice(0, FIELD_LIMIT);
    }
    return `${url.origin}${url.pathname}`.slice(0, FIELD_LIMIT);
  } catch { return "[URL omitted]"; }
}

function safeText(value: string): string {
  const text = redactJson(value).text;
  const pattern = /("(?:[^"\\]|\\.)*"|[a-zA-Z][a-zA-Z0-9_-]*)\s*[:=]\s*/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const raw = match[1]!;
    const name = decodedName(raw);
    if (!isSensitiveName(name)) continue;
    const rest = text.slice(pattern.lastIndex);
    if (rest.startsWith(JSON.stringify(REDACTED))) continue;
    if (!isSensitiveField(name, /^[^\s,;&}\]]*/.exec(rest)![0])) continue;
    return `${text.slice(0, pattern.lastIndex)}${REDACTED} [remaining omitted]`
      .slice(0, FIELD_LIMIT);
  }
  return text.slice(0, FIELD_LIMIT);
}

function decodedName(raw: string): string {
  try { return raw.startsWith('"') ? JSON.parse(raw) as string : raw; }
  catch { return raw; }
}

export function historyBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
