import { z } from "zod";

const Time = z.number().nonnegative().finite();
const Version = z.string().max(40);
const Clip = z.object({ x: z.number().finite(), y: z.number().finite(),
  width: z.number().positive().finite(), height: z.number().positive().finite(),
  scale: z.number().positive().finite().optional() }).strict();
export const ScreenshotContextSchema = z.object({
  status: z.enum(["ok", "unavailable", "timeout"]),
  at: Time,
  tab: z.object({
    active: z.boolean().optional(), discarded: z.boolean().optional(),
    frozen: z.boolean().optional(),
    status: z.enum(["loading", "complete", "unloaded"]).optional(),
    windowId: z.number().int().optional(),
  }).strict().optional(),
  window: z.object({
    focused: z.boolean().optional(),
    state: z.enum(["normal", "minimized", "maximized", "fullscreen",
      "locked-fullscreen"]).optional(),
    width: z.number().int().optional(), height: z.number().int().optional(),
  }).strict().optional(),
}).strict();
export const ScreenshotRecordSchema = z.object({
  diagnosticId: z.uuid(), tabId: z.number().int().positive(),
  workerId: z.uuid(), workerStartedAt: Time,
  extensionVersion: Version, toolDefsVersion: Version,
  chromeVersionHint: Version.nullable(),
  requestedAt: Time,
  input: z.object({ format: z.enum(["png", "jpeg"]),
    quality: z.number().int().min(1).max(100).optional(),
    scale: z.number().positive().finite(), clip: Clip.optional() }).strict(),
  before: ScreenshotContextSchema.optional(),
  after: ScreenshotContextSchema.optional(),
  viewport: z.object({ width: z.number().positive().finite(),
    height: z.number().positive().finite(), dpr: z.number().positive().finite(),
    scrollX: z.number().finite(), scrollY: z.number().finite(),
    pageState: z.object({
      visibilityState: z.enum(["visible", "hidden", "prerender"]),
      hasFocus: z.boolean(),
    }).strict().nullable().optional(),
  }).strict().optional(),
  captureParams: z.object({ format: z.enum(["png", "jpeg"]),
    quality: z.number().int().min(1).max(100).optional(),
    captureBeyondViewport: z.literal(false), clip: Clip,
  }).strict().optional(),
  callerOutcome: z.enum(["pending", "success", "error", "timeout"]),
  callerFinishedAt: Time.optional(), callerElapsedMs: Time.optional(),
  cdpOutcome: z.enum(["not_sent", "pending", "success", "error"]),
  cdpSentAt: Time.optional(), cdpFinishedAt: Time.optional(),
  cdpElapsedMs: Time.optional(), cdpLate: z.boolean().optional(),
  cdpTimedOutAt: Time.optional(),
  errorKind: z.enum(["timeout", "tab_gone", "other"]).optional(),
  tabRemovedAt: Time.optional(), debuggerDetachedAt: Time.optional(),
}).strict();
export type ScreenshotRecord = z.infer<typeof ScreenshotRecordSchema>;
export type ScreenshotContext = z.infer<typeof ScreenshotContextSchema>;

export const DIAGNOSTIC_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const DIAGNOSTIC_BUCKET_LIMIT = 50;
export const DIAGNOSTIC_MAX_BYTES = 512_000;
export const ScreenshotLogSchema = z.object({
  version: z.literal(1), records: z.array(ScreenshotRecordSchema).max(150),
}).strict().refine((value) => new Set(value.records.map((row) => row.diagnosticId))
  .size === value.records.length, "Diagnostic ids must be unique.");

export function retainedRecords(records: readonly ScreenshotRecord[], now: number) {
  const fresh = records.filter((record) => record.requestedAt > now
    - DIAGNOSTIC_RETENTION_MS);
  const success = fresh.filter((row) => row.callerOutcome === "success")
    .slice(-DIAGNOSTIC_BUCKET_LIMIT);
  const failed = fresh.filter((row) => row.callerOutcome === "error"
    || row.callerOutcome === "timeout")
    .slice(-DIAGNOSTIC_BUCKET_LIMIT);
  const pending = fresh.filter((row) => row.callerOutcome === "pending")
    .slice(-DIAGNOSTIC_BUCKET_LIMIT);
  return [...success, ...failed, ...pending]
    .sort((a, b) => a.requestedAt - b.requestedAt);
}
