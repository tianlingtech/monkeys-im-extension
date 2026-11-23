import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { OBSERVATION_DOMAINS, type ChildOwner, type ChildSource,
  type ObservationKind } from "./child-source.js";
import { serviceTargets } from "./service-targets.js";
import { SESSION_LIMIT, SessionSourceSchema, sessionState,
  type SessionSource } from "./session-state.js";

const ChildIdSchema = z.object({ sessionId: z.string().min(1).max(1024) });
const SUPPORTED = new Set(["iframe", "worker", "service_worker"]);
const ERROR_LIMIT = 20;
interface ChildFailure {
  operation: string;
  message: string;
  sessionId?: string;
}
interface ChildRecord extends ChildOwner {
  enabled: Set<ObservationKind>;
  pending: Map<ObservationKind, Promise<void>>;
  preserved: boolean;
}
class Children {
  public readonly records = new Map<string, ChildRecord>();
  public readonly kinds = new Set<ObservationKind>();
  public readonly errors = new Map<string, ChildFailure>();
  public truncated = false;
}

export class ChildSessions {
  private readonly tabs = new Map<number, Children>();
  private readonly configs = new Map<string, Record<string, unknown>>();
  private readonly configWork = new Map<string, Promise<void>>();
  private readonly configured = new Set<string>();
  private relayGeneration: object = {};

  public constructor() {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      this.onEvent(source, method, params);
    });
    debuggerManager.onDetached((tabId) => this.clear(tabId));
    chrome.tabs.onRemoved.addListener((tabId) => this.clear(tabId));
    chrome.debugger.onDetach.addListener((source) => {
      const parsed = SessionSourceSchema.safeParse(source);
      if (!parsed.success || !parsed.data.sessionId) return;
      const state = this.tabs.get(parsed.data.tabId);
      const record = state?.records.get(parsed.data.sessionId);
      if (state && record) this.remove(state, record);
      for (const child of state?.records.values() ?? []) {
        if (!child.preserved && !sessionState.child({
          tabId: child.tabId, sessionId: child.source.sessionId,
        })) this.remove(state!, child);
      }
    });
    chrome.tabs.onUpdated.addListener((tabId, change) => {
      if (change.status !== "loading") return;
      const state = this.tabs.get(tabId);
      for (const record of state?.records.values() ?? []) {
        if (record.source.targetType === "service_worker") this.remove(state!, record);
      }
    });
  }

  public async observe(tabId: number, kind: ObservationKind): Promise<void> {
    const state = this.tabs.get(tabId) ?? new Children();
    this.tabs.set(tabId, state);
    state.kinds.add(kind);
    await this.attempt(state, "autoAttach", undefined,
      () => this.configure({ tabId }));
    for (let round = 0; round < SESSION_LIMIT; round += 1) {
      if (this.tabs.get(tabId) !== state) return;
      const pending = [...state.records.values()]
        .filter((record) => record.pending.has(kind) || !this.current(record, kind));
      if (pending.length === 0) break;
      const count = state.records.size;
      await Promise.all(pending.map((record) => this.initialize(state, record, kind)));
      if (state.records.size === count) break;
    }
  }

  public status(tabId: number, kind: ObservationKind) {
    const state = this.tabs.get(tabId);
    try {
      sessionState.snapshot({ tabId }, "Target.setAutoAttach");
    } catch {
      if (state) {
        state.truncated = true;
        if (state.errors.size < ERROR_LIMIT) state.errors.set("stateSnapshot", {
          operation: "stateSnapshot",
          message: "Active debugger state is incomplete; detach and retry.",
        });
      }
    }
    const active = [...(state?.records.values() ?? [])]
      .filter((record) => !record.pending.has(kind) && this.current(record, kind)).length;
    return { active, errors: [...(state?.errors.values() ?? [])],
      truncated: state?.truncated ?? false };
  }

  public sources(rawSource: unknown, kind: ObservationKind): readonly ChildOwner[] {
    const parsed = SessionSourceSchema.safeParse(rawSource);
    if (parsed.success && parsed.data.sessionId) {
      const record = this.tabs.get(parsed.data.tabId)?.records
        .get(parsed.data.sessionId);
      return record && record.source.targetType !== "service_worker" &&
        this.current(record, kind) ? [record] : [];
    }
    const direct = z.object({ targetId: z.string(), sessionId: z.string().optional() })
      .safeParse(rawSource);
    if (!direct.success || direct.data.sessionId) return [];
    return serviceTargets.sources(direct.data.targetId, kind)
      .filter((owner) => this.current(owner, kind));
  }

  public assertCurrent(tabId: number, source: ChildSource, kind: ObservationKind) {
    if (!this.current({ tabId, source }, kind)) {
      throw new ToolError("TOOL_ERROR", "Child observation is unavailable or expired.");
    }
  }

  public isReady(tabId: number, source: ChildSource, kind: ObservationKind): boolean {
    const record = this.tabs.get(tabId)?.records.get(source.sessionId);
    return Boolean(record && !record.pending.has(kind) &&
      this.current({ tabId, source }, kind));
  }

  public route(tabId: number, source: ChildSource): chrome.debugger.Debuggee {
    this.assertCurrent(tabId, source, "network");
    return source.targetType === "service_worker" ? { targetId: source.targetId }
      : { tabId, sessionId: source.sessionId } as chrome.debugger.Debuggee;
  }

  public async relayCommand<T>(
    source: SessionSource, method: string, params: Record<string, unknown>,
    send: () => Promise<T>,
  ): Promise<T> {
    if (method === "Target.detachFromTarget" && typeof params.sessionId === "string") {
      const record = this.tabs.get(source.tabId)?.records.get(params.sessionId);
      if (record?.source.targetType === "service_worker") {
        return await this.preserveServiceDetach(record, send);
      }
    }
    if (method !== "Target.setAutoAttach") return await send();
    const key = sourceKey(source);
    const generation = this.relayGeneration;
    return await this.serialize(key, async () => {
      const result = await send();
      if (this.relayGeneration === generation) {
        this.configs.set(key, params);
        this.configured.delete(key);
      }
      return result;
    });
  }

  private async preserveServiceDetach<T>(record: ChildRecord, send: () => Promise<T>) {
    const previous = record.preserved;
    record.preserved = true;
    try {
      return await send();
    } catch (error) {
      record.preserved = previous;
      const state = this.tabs.get(record.tabId);
      if (state?.records.get(record.source.sessionId) === record &&
        !sessionState.child({ tabId: record.tabId,
          sessionId: record.source.sessionId })) {
        this.remove(state, record);
      }
      throw error;
    }
  }

  public relayChanged(connected: boolean): void {
    const generation = {};
    this.relayGeneration = generation;
    this.configs.clear();
    this.configured.clear();
    if (connected) return;
    for (const [tabId, state] of this.tabs) {
      if (state.kinds.size === 0) continue;
      void this.attempt(state, "autoAttach", undefined,
        () => this.resumeOwnCapture(tabId, state, generation));
    }
  }

  private async resumeOwnCapture(tabId: number, state: Children, generation: object) {
    if (this.relayGeneration !== generation || this.tabs.get(tabId) !== state) return;
    await this.configure({ tabId });
    for (const child of sessionState.children(tabId)) {
      if (this.relayGeneration !== generation || this.tabs.get(tabId) !== state) return;
      const source = { tabId, sessionId: child.params.sessionId };
      await this.configure(source);
      if (child.params.waitingForDebugger &&
        this.relayGeneration === generation &&
        sessionState.child(source)?.epoch === child.epoch) {
        await debuggerManager.command(source, "Runtime.runIfWaitingForDebugger");
        if (sessionState.child(source)?.epoch === child.epoch) {
          sessionState.resumed(source);
        }
      }
    }
  }

  private current(owner: ChildOwner, kind: ObservationKind): boolean {
    const record = this.tabs.get(owner.tabId)?.records.get(owner.source.sessionId);
    if (record?.source !== owner.source || !record.enabled.has(kind)) return false;
    if (owner.source.targetType === "service_worker") {
      return serviceTargets.current(owner, kind);
    }
    return Boolean(sessionState.child({
      tabId: owner.tabId, sessionId: owner.source.sessionId,
    }));
  }

  private async initialize(
    state: Children, record: ChildRecord, kind: ObservationKind,
  ): Promise<void> {
    if (record.pending.has(kind)) return await record.pending.get(kind)!;
    const work = Promise.resolve().then(() => this.attempt(
      state, OBSERVATION_DOMAINS[kind], record.source.sessionId,
      () => this.enable(state, record, kind),
    ));
    record.pending.set(kind, work);
    try { await work; } finally { record.pending.delete(kind); }
  }

  private async enable(state: Children, record: ChildRecord, kind: ObservationKind) {
    this.assertRecord(state, record);
    if (record.source.targetType === "service_worker") {
      if (record.enabled.has(kind) && !serviceTargets.current(record, kind)) {
        record.source = { ...record.source };
        record.enabled.clear();
      }
      await serviceTargets.enable(record, kind);
    } else {
      const target = { tabId: record.tabId, sessionId: record.source.sessionId };
      const finish = kind === "console" ? sessionState.runtimeCommand(target, true)
        : undefined;
      record.enabled.add(kind);
      try {
        await debuggerManager.command(target, OBSERVATION_DOMAINS[kind]);
        finish?.(true);
        this.assertRecord(state, record);
        await this.configure(target);
      } catch (error) {
        finish?.(false);
        record.enabled.delete(kind);
        throw error;
      }
    }
    this.assertRecord(state, record);
    record.enabled.add(kind);
  }

  private assertRecord(state: Children, record: ChildRecord): void {
    if (this.tabs.get(record.tabId) !== state ||
      state.records.get(record.source.sessionId) !== record) {
      throw new ToolError(
        "TOOL_ERROR", "Child observation ended during initialization.",
      );
    }
  }

  private async configure(source: SessionSource): Promise<void> {
    const key = sourceKey(source);
    const tab = this.tabs.get(source.tabId);
    const session = sessionState.generation(source);
    const relay = this.relayGeneration;
    await this.serialize(key, async () => {
      if (this.tabs.get(source.tabId) !== tab || this.relayGeneration !== relay ||
        sessionState.generation(source) !== session) return;
      if (this.configs.get(key)?.autoAttach === true || this.configured.has(key)) {
        return;
      }
      if (this.configs.get(key)?.autoAttach === false) {
        throw new ToolError(
          "TOOL_ERROR", "Child auto-attach was disabled by the relay.",
        );
      }
      await debuggerManager.command(source, "Target.setAutoAttach", {
        autoAttach: true, waitForDebuggerOnStart: false, flatten: true,
      });
      if (this.tabs.get(source.tabId) !== tab || this.relayGeneration !== relay ||
        sessionState.generation(source) !== session) return;
      this.configured.add(key);
      sessionState.snapshot(source, "Target.setAutoAttach");
    });
  }

  private async serialize<T>(key: string, work: () => Promise<T>): Promise<T> {
    const result = (this.configWork.get(key) ?? Promise.resolve()).then(work);
    const settled = result.then(() => undefined, () => undefined);
    this.configWork.set(key, settled);
    try { return await result; } finally {
      if (this.configWork.get(key) === settled) this.configWork.delete(key);
    }
  }

  private async attempt(
    state: Children, operation: string, sessionId: string | undefined,
    work: () => Promise<void>,
  ): Promise<void> {
    const key = `${operation}:${sessionId ?? ""}`;
    try {
      await work();
      state.errors.delete(key);
    } catch {
      if (state.errors.has(key) || state.errors.size < ERROR_LIMIT) {
        state.errors.set(key, { operation, ...(sessionId ? { sessionId } : {}),
          message: `Child observation ${operation} failed.` });
      } else state.truncated = true;
    }
  }

  private onEvent(rawSource: unknown, method: string, params: unknown): void {
    const parsed = SessionSourceSchema.safeParse(rawSource);
    if (!parsed.success) return;
    if (method !== "Target.attachedToTarget" &&
      method !== "Target.detachedFromTarget") {
      return;
    }
    const childId = ChildIdSchema.safeParse(params);
    if (!childId.success) return;
    const { tabId } = parsed.data;
    const state = this.tabs.get(tabId) ?? new Children();
    this.tabs.set(tabId, state);
    if (method === "Target.attachedToTarget") {
      this.add(state, tabId, childId.data.sessionId);
    } else {
      const record = state.records.get(childId.data.sessionId);
      if (record && !record.preserved) this.remove(state, record);
      for (const candidate of state.records.values()) {
        if (!candidate.preserved && !sessionState.child({
          tabId, sessionId: candidate.source.sessionId,
        })) this.remove(state, candidate);
      }
    }
  }

  private add(state: Children, tabId: number, sessionId: string): void {
    const child = sessionState.child({ tabId, sessionId });
    if (!child) { state.truncated = true; return; }
    if (!SUPPORTED.has(child.params.targetInfo.type)) return;
    if (state.records.size >= SESSION_LIMIT && !state.records.has(sessionId)) {
      state.truncated = true;
      return;
    }
    const previous = state.records.get(sessionId);
    if (previous) this.remove(state, previous);
    const source: ChildSource = { sessionId,
      targetId: child.params.targetInfo.targetId,
      targetType: child.params.targetInfo.type as ChildSource["targetType"],
      parentSessionId: child.source.sessionId ?? null };
    const record: ChildRecord = { tabId, source, enabled: new Set(),
      pending: new Map(), preserved: false };
    state.records.set(sessionId, record);
    for (const kind of state.kinds) void this.initialize(state, record, kind);
  }

  private remove(state: Children, record: ChildRecord): void {
    state.records.delete(record.source.sessionId);
    const key = sourceKey({ tabId: record.tabId, sessionId: record.source.sessionId });
    this.configs.delete(key);
    this.configured.delete(key);
    if (record.source.targetType === "service_worker") {
      void this.attempt(state, "release", record.source.sessionId,
        async () => {
          try {
            await serviceTargets.release(record);
          } catch {
            console.warn("Service worker release failed; retrying.", {
              tabId: record.tabId, sessionId: record.source.sessionId,
            });
            try { await serviceTargets.release(record); } catch (error) {
              console.error("Service worker release retry failed.", {
                tabId: record.tabId, sessionId: record.source.sessionId,
              });
              throw error;
            }
          }
        });
    }
  }

  private clear(tabId: number): void {
    const state = this.tabs.get(tabId);
    this.tabs.delete(tabId);
    if (state) for (const record of state.records.values()) this.remove(state, record);
    for (const key of this.configs.keys()) {
      if (key.startsWith(`${tabId}:`)) this.configs.delete(key);
    }
    for (const key of this.configured) {
      if (key.startsWith(`${tabId}:`)) this.configured.delete(key);
    }
  }
}

function sourceKey(source: SessionSource): string {
  return `${source.tabId}:${source.sessionId ?? ""}`;
}

export const childSessions = new ChildSessions();
