import type { z } from "zod";
import { HISTORY_MAX_BYTES, HISTORY_MAX_RECORDS,
  type ObservationHistoryInputSchema } from "@mie/tool-defs/schemas";

import { ToolError } from "../errors.js";
import type { ConsoleEntry, NetworkEntry } from "./events.js";
import { HistoryDataSchema, HistoryRecordSchema,
  historyBytes, historyRecord, sanitizeRecord,
  type HistoryData, type HistoryRecord } from "./history-record.js";

export const HISTORY_STORAGE_KEY = "mie.observationHistory.v1";
const OUTPUT_LIMIT = 50_000;
const ENVELOPE_RESERVE = 512;
const SCOPE = "Local observation snapshots, newest first. " +
  "Historical tab/capture/source identifiers do not restore live request eligibility. " +
  "No guaranteed unwritten history.";
type ReadOptions = Pick<z.infer<typeof ObservationHistoryInputSchema>,
  "tabId" | "captureId" | "kind" | "beforeId" | "limit">;
interface Item { record: HistoryRecord; bytes: number }

export class ObservationHistory {
  private enabled = false;
  private items: readonly Item[] = [];
  private bytes = 0;
  private dropped = 0;
  private stored = false;
  private loadError = false;
  private error: string | null = null;
  private revision = 0;
  private savedRevision = 0;
  private savedData: HistoryData = {
    version: 1, enabled: false, dropped: 0, records: [],
  };
  private clearGeneration = 0;
  private writing: Promise<void> | undefined;
  private mutations: Promise<void> = Promise.resolve();
  private readonly loaded: Promise<void>;

  public constructor() { this.loaded = this.load(); }

  public async ready(): Promise<void> { await this.loaded; }

  public async status() {
    await this.ready();
    return this.statusValue();
  }

  public record(
    captureId: string, tabId: number, kind: "console" | "network",
    entry: ConsoleEntry | NetworkEntry,
  ): void {
    if (!this.enabled || this.error) return;
    try {
      const record = historyRecord(captureId, tabId, kind, entry);
      const item = { record, bytes: historyBytes(record) + 1 };
      this.items = [...this.items, item];
      this.bytes += item.bytes;
      this.trim();
      this.changed();
    } catch { this.failed("snapshot"); }
  }

  public async configure(enabled: boolean) {
    return await this.mutate(async () => {
      await this.ready();
      if (this.loadError) this.assertHealthy();
      this.error = null;
      this.enabled = enabled;
      const revision = this.changed();
      try { await this.persisted(revision); } catch (error) {
        if (enabled) this.enabled = false;
        throw error;
      }
      return this.statusValue();
    });
  }

  public async clear() {
    return await this.mutate(async () => {
      await this.ready();
      if (this.loadError) this.enabled = false;
      this.loadError = false;
      this.error = null;
      this.items = [];
      this.bytes = 0;
      this.dropped = 0;
      this.clearGeneration += 1;
      await this.persisted(this.changed());
      return this.statusValue();
    });
  }

  public async read(input: ReadOptions) {
    await this.ready();
    this.assertHealthy();
    const generation = this.clearGeneration;
    await this.persisted(this.revision);
    if (generation !== this.clearGeneration) {
      throw new ToolError("TOOL_ERROR", "History was cleared during the read.");
    }
    const snapshot = this.savedData.records;
    const state = this.statusValue(this.savedData);
    const before = input.beforeId === undefined ? snapshot.length
      : snapshot.findIndex((record) => record.id === input.beforeId);
    if (before === -1) {
      throw new ToolError("TOOL_ERROR", "History cursor is unknown or expired.");
    }
    const matches = snapshot.slice(0, before)
      .filter((record) => matchesFilter(record, input)).reverse();
    const format = (count: number) => ({ ...state, pendingWrite: false, error: null,
      records: matches.slice(0, count), omitted: matches.length - count,
      nextCursor: count < matches.length && count > 0
        ? matches[count - 1]!.id : null });
    let low = 0;
    let high = Math.min(input.limit ?? 100, matches.length);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (JSON.stringify(format(middle)).length <= OUTPUT_LIMIT) low = middle;
      else high = middle - 1;
    }
    return format(low);
  }

  private async load(): Promise<void> {
    try {
      const saved = await chrome.storage.local.get(HISTORY_STORAGE_KEY);
      const raw: unknown = saved[HISTORY_STORAGE_KEY];
      if (raw === undefined) return;
      if (historyBytes(raw) > HISTORY_MAX_BYTES) {
        throw new Error("History is too large.");
      }
      const data = HistoryDataSchema.parse(raw);
      this.enabled = data.enabled;
      this.dropped = data.dropped;
      this.stored = true;
      this.items = data.records.map((value) => {
        const record = HistoryRecordSchema.parse(sanitizeRecord(value));
        return { record, bytes: historyBytes(record) + 1 };
      });
      this.bytes = this.items.reduce((sum, item) => sum + item.bytes, 0);
      this.trim();
      this.savedData = this.data();
      if (JSON.stringify(raw) !== JSON.stringify(this.data())) this.changed();
    } catch {
      this.enabled = false;
      this.loadError = true;
      this.failed("load");
    }
  }

  private statusValue(data = this.data()) {
    return {
      enabled: data.enabled, count: data.records.length, dropped: data.dropped,
      bytes: this.stored || this.revision > 0 ? historyBytes(data) : 0,
      maxRecords: HISTORY_MAX_RECORDS, maxBytes: HISTORY_MAX_BYTES,
      pendingWrite: this.revision > this.savedRevision || this.writing !== undefined,
      error: this.error, scope: SCOPE,
    };
  }

  private data() {
    return { version: 1 as const, enabled: this.enabled, dropped: this.dropped,
      records: this.items.map((item) => item.record) };
  }

  private trim(): void {
    while (this.items.length > HISTORY_MAX_RECORDS ||
      this.bytes + ENVELOPE_RESERVE > HISTORY_MAX_BYTES) {
      this.bytes -= this.items[0]!.bytes;
      this.items = this.items.slice(1);
      this.dropped += 1;
    }
  }

  private changed(): number {
    this.revision += 1;
    this.startWrite();
    return this.revision;
  }

  private startWrite(): void {
    if (this.writing || this.error || this.revision <= this.savedRevision) return;
    let revision = this.revision;
    let data = this.data();
    const writing = Promise.resolve().then(async () => {
      revision = this.revision;
      data = this.data();
      if (historyBytes(data) > HISTORY_MAX_BYTES) {
        throw new Error("History is too large.");
      }
      await chrome.storage.local.set({ [HISTORY_STORAGE_KEY]: data });
    });
    this.writing = writing;
    void writing.then(() => {
      this.savedRevision = revision;
      this.savedData = data;
      this.stored = true;
      this.writing = undefined;
      this.startWrite();
    }, () => {
      this.writing = undefined;
      this.failed("write");
    });
  }

  private async persisted(revision: number): Promise<void> {
    while (this.savedRevision < revision) {
      this.assertHealthy();
      this.startWrite();
      try { await this.writing; } catch { this.assertHealthy(); }
    }
    this.assertHealthy();
  }

  private assertHealthy(): void {
    if (this.error) throw new ToolError("TOOL_ERROR", this.error);
  }

  private failed(operation: string): void {
    this.error = `History ${operation} failed. ` +
      (this.loadError ? "Clear history to recover." : "Configure or clear to retry.");
    console.warn("Observation history operation failed.", { operation });
  }

  private async mutate<T>(work: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(work);
    this.mutations = result.then(() => undefined, () => undefined);
    return await result;
  }
}

function matchesFilter(record: HistoryRecord, input: ReadOptions): boolean {
  return (input.tabId === undefined || record.tabId === input.tabId) &&
    (input.captureId === undefined || record.captureId === input.captureId) &&
    (input.kind === undefined || record.kind === input.kind);
}

export const observationHistory = new ObservationHistory();
