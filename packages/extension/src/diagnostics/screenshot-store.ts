import type { z } from "zod";
import type { ScreenshotDiagnosticsInputSchema,
  ScreenshotDiagnosticMetadata } from "@mie/tool-defs/schemas";
import { ToolError } from "../errors.js";
import { DIAGNOSTIC_BUCKET_LIMIT, DIAGNOSTIC_MAX_BYTES,
  DIAGNOSTIC_RETENTION_MS, ScreenshotLogSchema, ScreenshotRecordSchema,
  retainedRecords, type ScreenshotRecord } from "./screenshot-record.js";

export const SCREENSHOT_LOG_KEY = "mie.screenshotDiagnostics.v1";
export const DIAGNOSTIC_IO_WAIT_MS = 200;
export interface DiagnosticToken { id: string; generation: number }
type Options = z.infer<typeof ScreenshotDiagnosticsInputSchema>;

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Diagnostic storage timed out.")),
        DIAGNOSTIC_IO_WAIT_MS);
    })]);
  } finally { clearTimeout(timer); }
}

export class ScreenshotStore {
  private records: readonly ScreenshotRecord[] = [];
  private revision = 0;
  private savedRevision = 0;
  private generation = 0;
  private writing: Promise<void> | undefined;
  private error: "load_failed" | "write_failed" | "record_failed" | null = null;
  private readonly loaded: Promise<void>;

  public constructor() { this.loaded = this.load(); }

  public async ready(): Promise<void> { await this.loaded; }

  public create(record: ScreenshotRecord): DiagnosticToken {
    const token = { id: record.diagnosticId, generation: this.generation };
    if (this.error === "load_failed") return token;
    try {
      this.records = [...this.records, ScreenshotRecordSchema.parse(record)];
      this.changed();
    } catch { this.failed("record_failed"); }
    return token;
  }

  public update(token: DiagnosticToken, patch: Partial<ScreenshotRecord>): void {
    if (token.generation !== this.generation) return;
    const current = this.records.find((row) => row.diagnosticId === token.id);
    if (!current) return;
    try {
      const next = ScreenshotRecordSchema.parse({ ...current, ...patch });
      this.records = this.records.map((row) => row === current ? next : row);
      this.changed();
    } catch { this.failed("record_failed"); }
  }

  public lifecycle(tabId: number, workerId: string,
    field: "tabRemovedAt" | "debuggerDetachedAt"): void {
    const matches = this.records.filter((row) => row.tabId === tabId
      && row.workerId === workerId && row[field] === undefined);
    if (!matches.length) return;
    const at = Date.now();
    this.records = this.records.map((row) => matches.includes(row)
      ? { ...row, [field]: at } : row);
    this.changed();
  }

  public metadata(token: DiagnosticToken): ScreenshotDiagnosticMetadata {
    const found = token.generation === this.generation && this.records.some(
      (row) => row.diagnosticId === token.id);
    return { diagnosticId: token.id, diagnosticStatus: this.error || !found
      ? "unavailable" : this.savedRevision < this.revision ? "pending" : "saved" };
  }

  public async read(input: Options, readerWorkerId: string) {
    await this.ready();
    this.trim();
    const matches = [...this.records].reverse().filter((row) =>
      (input.tabId === undefined || row.tabId === input.tabId)
      && (input.diagnosticId === undefined || row.diagnosticId === input.diagnosticId));
    return { ...this.status(), records: matches.slice(0, input.limit ?? 20),
      matched: matches.length, readerWorkerId,
      scope: "Local metadata only. Pending calls from an older worker have unknown "
        + "outcomes. Lifecycle annotations are limited to the recording worker. "
        + "Focus emulation is not physical window focus. Unwritten history may be lost." };
  }

  public async clear() {
    await this.ready();
    this.generation += 1;
    this.records = [];
    this.error = null;
    this.changed();
    const generation = this.generation;
    try { await bounded(this.flush()); } catch {
      throw new ToolError("TOOL_ERROR", "Screenshot diagnostic clear was not "
        + "confirmed in storage. Read storage status before retrying.");
    }
    if (generation !== this.generation || this.error) {
      throw new ToolError("TOOL_ERROR", "Screenshot diagnostic clear was interrupted.");
    }
    return { ...this.status(), cleared: true };
  }

  private status() {
    return { count: this.records.length, retentionMs: DIAGNOSTIC_RETENTION_MS,
      maxSuccessRecords: DIAGNOSTIC_BUCKET_LIMIT,
      maxFailureRecords: DIAGNOSTIC_BUCKET_LIMIT,
      maxPendingRecords: DIAGNOSTIC_BUCKET_LIMIT,
      pendingWrite: this.savedRevision < this.revision, storageError: this.error,
      storageStatus: this.error ? "unavailable"
        : this.savedRevision < this.revision ? "pending" : "saved" };
  }

  private async load(): Promise<void> {
    try {
      const result = await bounded(chrome.storage.local.get(SCREENSHOT_LOG_KEY));
      const raw: unknown = result[SCREENSHOT_LOG_KEY];
      if (raw === undefined) return;
      if (JSON.stringify(raw).length > DIAGNOSTIC_MAX_BYTES) throw new Error("Too large.");
      this.records = [...ScreenshotLogSchema.parse(raw).records]
        .sort((a, b) => a.requestedAt - b.requestedAt);
      this.trim();
    } catch { this.failed("load_failed"); }
  }

  private trim(): void {
    const retained = retainedRecords(this.records, Date.now());
    if (retained.length === this.records.length) return;
    this.records = retained;
    this.revision += 1;
    this.startWrite();
  }

  private changed(): void {
    this.records = retainedRecords(this.records, Date.now());
    this.revision += 1;
    this.startWrite();
  }

  private startWrite(): void {
    if (this.writing || this.error || this.savedRevision >= this.revision) return;
    const revision = this.revision;
    const data = { version: 1 as const, records: this.records };
    const writing = Promise.resolve().then(async () => {
      if (JSON.stringify(data).length > DIAGNOSTIC_MAX_BYTES) throw new Error("Too large.");
      await chrome.storage.local.set({ [SCREENSHOT_LOG_KEY]: data });
      this.savedRevision = revision;
    });
    this.writing = writing;
    void writing.then(() => {
      this.writing = undefined;
      this.startWrite();
    }, () => {
      this.writing = undefined;
      this.failed("write_failed");
    });
  }

  private async flush(): Promise<void> {
    while (this.savedRevision < this.revision) {
      if (this.error) throw new Error("Diagnostic storage unavailable.");
      this.startWrite();
      await this.writing;
    }
  }

  private failed(error: NonNullable<ScreenshotStore["error"]>): void {
    this.error = error;
    console.warn("Screenshot diagnostic storage unavailable.", { reason: error });
  }
}
