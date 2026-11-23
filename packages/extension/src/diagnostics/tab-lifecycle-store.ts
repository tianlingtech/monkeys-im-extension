import { z } from "zod";

export const TAB_LIFECYCLE_KEY = "mie.tabLifecycle.v1";
export const LIFECYCLE_LIMIT = 200;
export const LIFECYCLE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const IO_TIMEOUT_MS = 200;
const Id = z.number().int();
export const LifecycleFieldsSchema = z.object({
  event: z.enum(["worker_started", "tab_state", "tab_removed", "tab_unmanaged",
    "group_state", "group_removed", "window_removed", "debugger_detached",
    "debugger_attached", "close_requested", "close_succeeded", "close_failed",
    "preserved_tab"]),
  tabId: Id.optional(), windowId: Id.optional(), groupId: Id.optional(),
  openerTabId: Id.optional(), managed: z.boolean().optional(),
  active: z.boolean().optional(), pinned: z.boolean().optional(),
  discarded: z.boolean().optional(), frozen: z.boolean().optional(),
  blank: z.boolean().optional(), collapsed: z.boolean().optional(),
  shared: z.boolean().optional(), isWindowClosing: z.boolean().optional(),
  status: z.enum(["unloaded", "loading", "complete"]).optional(),
  detachReason: z.enum(["target_closed", "canceled_by_user", "other"]).optional(),
}).strict();
const RecordSchema = LifecycleFieldsSchema.extend({
  at: z.number().int().nonnegative(), workerId: z.uuid(),
}).strict();
const DataSchema = z.object({ version: z.literal(1),
  records: z.array(RecordSchema).max(LIFECYCLE_LIMIT) }).strict();
type Record = z.infer<typeof RecordSchema>;

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Lifecycle storage timed out.")),
        IO_TIMEOUT_MS);
    })]);
  } finally { clearTimeout(timer); }
}

export class TabLifecycleStore {
  private records: readonly Record[] = [];
  private readonly workerId = crypto.randomUUID();
  private readonly loaded: Promise<void>;
  private revision = 0;
  private savedRevision = 0;
  private writing = false;
  private error: "load_failed" | "write_failed" | "record_failed" | null = null;

  constructor() {
    this.loaded = this.load();
    this.record({ event: "worker_started" });
  }

  record(fields: unknown): void {
    const parsed = LifecycleFieldsSchema.safeParse(fields);
    if (!parsed.success) { this.failed("record_failed"); return; }
    this.records = this.trim([...this.records, { ...parsed.data,
      at: Date.now(), workerId: this.workerId }]);
    this.revision += 1;
    if (this.error === "write_failed") this.error = null;
    void this.loaded.then(() => this.write());
  }

  async read() {
    await this.loaded;
    const retained = this.trim(this.records);
    if (retained.length !== this.records.length) {
      this.records = retained;
      this.revision += 1;
      this.write();
    }
    return { records: [...this.records].reverse().slice(0, 50),
      retentionMs: LIFECYCLE_RETENTION_MS, capacity: LIFECYCLE_LIMIT,
      storageError: this.error, pendingWrite: this.savedRevision < this.revision,
      storageStatus: this.error ? "unavailable"
        : this.savedRevision < this.revision ? "pending" : "saved",
      scope: "Local managed-tab metadata only. No URLs, titles or content. "
        + "States are snapshots at their recorded times, not continuous monitoring. "
        + "Chrome exposes removal events, not unsuccessful tab-strip close clicks. "
        + "Unwritten events may be lost." };
  }

  private trim(records: readonly Record[]): Record[] {
    const cutoff = Date.now() - LIFECYCLE_RETENTION_MS;
    return records.filter(row => row.at > cutoff).slice(-LIFECYCLE_LIMIT);
  }

  private async load(): Promise<void> {
    try {
      const stored = await bounded(chrome.storage.local.get(TAB_LIFECYCLE_KEY));
      const raw: unknown = stored[TAB_LIFECYCLE_KEY];
      if (raw === undefined) return;
      const data = DataSchema.parse(raw);
      this.records = this.trim([...data.records, ...this.records]);
    } catch { this.failed("load_failed"); }
  }

  private write(): void {
    if (this.writing || this.error || this.savedRevision === this.revision) return;
    this.writing = true;
    const revision = this.revision;
    const data = { [TAB_LIFECYCLE_KEY]: {
      version: 1, records: this.records,
    } };
    void Promise.resolve().then(() => chrome.storage.local.set(data)).then(() => {
      this.savedRevision = revision;
      this.writing = false;
      this.write();
    }, () => {
      this.writing = false;
      this.failed("write_failed");
    });
  }

  private failed(reason: NonNullable<TabLifecycleStore["error"]>): void {
    if (this.error === reason) return;
    this.error = reason;
    console.warn("Tab lifecycle diagnostic unavailable.", { reason });
  }
}
