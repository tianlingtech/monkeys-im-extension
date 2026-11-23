import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { RelaySubscription } from "../relay-subscription.js";

export const SESSION_LIMIT = 128;
export const CONTEXT_LIMIT = 256;
const SNAPSHOT_LIMIT = 16_384;
export const SessionIdSchema = z.string().min(1).max(1024);
export const SessionSourceSchema = z.object({
  tabId: z.number().int().positive(), sessionId: SessionIdSchema.optional(),
});
const TargetInfoSchema = z.object({
  targetId: SessionIdSchema, type: z.string().min(1).max(128),
  url: z.string(),
}).passthrough();
const AttachedSchema = z.object({
  sessionId: SessionIdSchema, targetInfo: TargetInfoSchema,
  waitingForDebugger: z.boolean(),
}).passthrough();
const ContextSchema = z.object({ context: z.object({
  id: z.number().int(), uniqueId: z.string().optional(),
  origin: z.string(), name: z.string(),
}).passthrough() }).passthrough();
const DetachedSchema = z.object({ sessionId: SessionIdSchema });
const DestroyedSchema = z.object({ executionContextId: z.number().int() });

export type SessionSource = z.infer<typeof SessionSourceSchema>;
export interface StateEvent {
  replayed?: boolean;
  source: SessionSource;
  method: string;
  params: Record<string, unknown>;
}
export interface ChildSession {
  epoch: object;
  workerLoaded?: StateEvent;
  source: SessionSource;
  params: z.infer<typeof AttachedSchema>;
}
class TabState {
  public readonly children = new Map<string, ChildSession>();
  public readonly contexts = new Map<string, Map<number, StateEvent>>();
  public readonly runtime = new Map<string, RelaySubscription>();
  public error: string | undefined;
}

export class SessionState {
  private readonly tabs = new Map<number, TabState>();

  public constructor() {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      this.record(source, method, params);
    });
    debuggerManager.onDetached((tabId) => this.tabs.delete(tabId));
    chrome.tabs.onRemoved.addListener((tabId) => this.tabs.delete(tabId));
    chrome.debugger.onDetach.addListener((source) => {
      const parsed = SessionSourceSchema.safeParse(source);
      if (parsed.success && parsed.data.sessionId !== undefined) {
        this.removeChild(parsed.data.tabId, parsed.data.sessionId);
      }
    });
  }

  public children(tabId: number): readonly ChildSession[] {
    return [...(this.tabs.get(tabId)?.children.values() ?? [])];
  }

  public child(source: SessionSource): ChildSession | undefined {
    return this.tabs.get(source.tabId)?.children.get(source.sessionId ?? "");
  }

  public generation(source: SessionSource): object | undefined {
    return source.sessionId ? this.child(source)?.epoch : this.tabs.get(source.tabId);
  }

  public runtimeCommand(source: SessionSource, enabled: boolean) {
    const tab = this.tabs.get(source.tabId) ?? new TabState();
    this.tabs.set(source.tabId, tab);
    const key = source.sessionId ?? "";
    if (!tab.runtime.has(key) && tab.runtime.size >= SESSION_LIMIT + 1) {
      throw new ToolError("TOOL_ERROR", "Runtime session limit exceeded.");
    }
    const order = tab.runtime.get(key) ?? new RelaySubscription();
    tab.runtime.set(key, order);
    return order.begin(enabled);
  }

  public snapshot(source: SessionSource, method: string): readonly StateEvent[] {
    const tab = this.tabs.get(source.tabId);
    if (tab?.error) throw new ToolError("TOOL_ERROR", tab.error);
    if (method === "Runtime.enable") {
      const loaded = this.child(source)?.workerLoaded;
      return [...this.contexts(source), ...(loaded ? [loaded] : [])];
    }
    return this.children(source.tabId)
      .filter((child) => child.source.sessionId === source.sessionId)
      .map((child) => ({ ...child, method: "Target.attachedToTarget" }));
  }

  public contexts(source: SessionSource): readonly StateEvent[] {
    return [...(this.tabs.get(source.tabId)?.contexts
      .get(source.sessionId ?? "")?.values() ?? [])];
  }

  public resumed(source: SessionSource): void {
    const tab = this.tabs.get(source.tabId);
    const child = this.child(source);
    if (!tab || !child || !source.sessionId) return;
    tab.children.set(source.sessionId, { ...child,
      params: { ...child.params, waitingForDebugger: false } });
  }

  public runtimeDisabled(source: SessionSource, expired: readonly StateEvent[]): void {
    const contexts = this.tabs.get(source.tabId)?.contexts.get(source.sessionId ?? "");
    for (const event of expired) {
      for (const [id, current] of contexts ?? []) {
        if (current === event) contexts?.delete(id);
      }
    }
  }

  private record(rawSource: unknown, method: string, params: unknown): void {
    const parsed = SessionSourceSchema.safeParse(rawSource);
    if (!parsed.success || !STATE_EVENTS.has(method)) return;
    const source = parsed.data;
    const tab = this.tabs.get(source.tabId) ?? new TabState();
    this.tabs.set(source.tabId, tab);
    try {
      this.update(tab, source, method, params);
    } catch (error) {
      if (!(error instanceof z.ZodError) && !(error instanceof ToolError)) throw error;
      if (!tab.error) {
        console.warn("Debugger state snapshot is incomplete.", {
          tabId: source.tabId, method,
        });
      }
      tab.error = "Debugger state snapshot is incomplete; detach and retry.";
    }
  }

  private update(
    tab: TabState, source: SessionSource, method: string, params: unknown,
  ): void {
    if (method === "Target.detachedFromTarget") {
      this.removeChild(source.tabId, DetachedSchema.parse(params).sessionId);
    } else if (method === "Runtime.executionContextsCleared") {
      tab.contexts.delete(source.sessionId ?? "");
      this.clearWorkerLoaded(tab, source);
    } else if (method === "Runtime.executionContextDestroyed") {
      const removed = tab.contexts.get(source.sessionId ?? "")
        ?.delete(DestroyedSchema.parse(params).executionContextId);
      if (removed) this.clearWorkerLoaded(tab, source);
    } else if (method === "Inspector.workerScriptLoaded") {
      const child = this.child(source);
      if (!source.sessionId || !child ||
        !["worker", "service_worker"].includes(child.params.targetInfo.type)) return;
      const payload = z.object({}).strict().parse(params);
      tab.children.set(source.sessionId, { ...child,
        workerLoaded: { source, method, params: payload } });
    } else if (method === "Target.attachedToTarget") {
      this.attach(tab, source, params);
    } else if (method === "Target.targetInfoChanged") {
      const info = z.object({ targetInfo: TargetInfoSchema }).parse(params).targetInfo;
      assertSnapshotSize(info);
      for (const [id, child] of tab.children) {
        if (child.params.targetInfo.targetId === info.targetId) {
          const params = { ...child.params, targetInfo: info };
          assertSnapshotSize(params);
          tab.children.set(id, { ...child, params });
        }
      }
    } else {
      this.context(tab, source, params);
    }
  }

  private clearWorkerLoaded(tab: TabState, source: SessionSource): void {
    const child = this.child(source);
    if (!child || !source.sessionId) return;
    tab.children.set(source.sessionId, { ...child, workerLoaded: undefined });
  }

  private attach(tab: TabState, source: SessionSource, raw: unknown): void {
    const params = AttachedSchema.parse(raw);
    assertSnapshotSize(params);
    if (source.sessionId && !tab.children.has(source.sessionId)) {
      throw new ToolError("TOOL_ERROR", "Unknown parent debugger session.");
    }
    if (!tab.children.has(params.sessionId) && tab.children.size >= SESSION_LIMIT) {
      throw new ToolError("TOOL_ERROR", "Debugger session limit exceeded.");
    }
    tab.children.set(params.sessionId, { source, params, epoch: {} });
  }

  private context(tab: TabState, source: SessionSource, raw: unknown): void {
    if (source.sessionId && !tab.children.has(source.sessionId)) return;
    const params = ContextSchema.parse(raw);
    assertSnapshotSize(params);
    const key = source.sessionId ?? "";
    const contexts = tab.contexts.get(key) ?? new Map<number, StateEvent>();
    const count = [...tab.contexts.values()].reduce((sum, map) => sum + map.size, 0);
    if (!contexts.has(params.context.id) && count >= CONTEXT_LIMIT) {
      throw new ToolError("TOOL_ERROR", "Execution context limit exceeded.");
    }
    contexts.set(params.context.id, {
      source, method: "Runtime.executionContextCreated", params,
    });
    tab.contexts.set(key, contexts);
  }

  private removeChild(tabId: number, sessionId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const pending = [sessionId];
    const visited = new Set<string>();
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      for (const [childId, child] of tab.children) {
        if (child.source.sessionId === id) pending.push(childId);
      }
      tab.children.delete(id);
      tab.contexts.delete(id);
      tab.runtime.delete(id);
    }
  }
}

function assertSnapshotSize(value: unknown): void {
  if (JSON.stringify(value).length > SNAPSHOT_LIMIT) {
    throw new ToolError("TOOL_ERROR", "Debugger state snapshot limit exceeded.");
  }
}

const STATE_EVENTS = new Set([
  "Target.attachedToTarget", "Target.detachedFromTarget", "Target.targetInfoChanged",
  "Runtime.executionContextCreated", "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
  "Inspector.workerScriptLoaded",
]);

export const sessionState = new SessionState();
