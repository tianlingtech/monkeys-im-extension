import { z } from "zod";

import { debuggerManager } from "./debugger.js";
import { ToolError } from "./errors.js";
import { RelaySubscription } from "./relay-subscription.js";
import { sessionState, SessionSourceSchema,
  type SessionSource, type StateEvent } from "./observation/session-state.js";

interface Delivery {
  runtime: RelaySubscription;
  targets: RelaySubscription;
  readonly contexts: Set<number>;
  readonly sessions: Set<string>;
  workerLoaded: boolean;
  pendingReplies: number;
  deferredWorkers: boolean;
}

export class RelayStateSync {
  private deliveries = new Map<string, Delivery>();

  public constructor(private readonly emit: (event: StateEvent) => void) {
    debuggerManager.onDetached((tabId) => this.clearTab(tabId));
    chrome.tabs.onRemoved.addListener((tabId) => this.clearTab(tabId));
  }

  public reset(): void {
    this.deliveries = new Map();
  }

  public responseBoundary(source: SessionSource, method: string): () => () => void {
    if (!INITIALIZATION_COMMANDS.has(method) && !method.startsWith("Emulation.")) {
      return () => () => undefined;
    }
    const delivery = this.delivery(source);
    delivery.pendingReplies += 1;
    return () => {
      delivery.pendingReplies -= 1;
      if (this.deliveries.get(sourceKey(source)) !== delivery ||
        delivery.pendingReplies !== 0 || !delivery.deferredWorkers) {
        return () => undefined;
      }
      delivery.deferredWorkers = false;
      const events = sessionState.snapshot(source, "Target.setAutoAttach")
        .filter(isWorkerAttachment);
      return () => {
        if (this.deliveries.get(sourceKey(source)) !== delivery) return;
        for (const event of events) {
          const child = sessionState.child({ tabId: source.tabId,
            sessionId: event.params.sessionId as string });
          if (child?.params === event.params && this.accept(event)) {
            this.emit({ ...event, replayed: true });
          }
        }
      };
    };
  }

  public detached(source: SessionSource): void {
    if (!source.sessionId) return;
    for (const [key, delivery] of this.deliveries) {
      if (!key.startsWith(`${source.tabId}:`) ||
        !delivery.sessions.has(source.sessionId)) continue;
      const parentId = key.slice(key.indexOf(":") + 1);
      this.forward({ tabId: source.tabId,
        ...(parentId ? { sessionId: parentId } : {}) },
        "Target.detachedFromTarget", { sessionId: source.sessionId });
      return;
    }
    this.clearSource(source);
  }

  public forward(rawSource: unknown, method: string, params: object): void {
    const parsed = SessionSourceSchema.safeParse(rawSource);
    if (!parsed.success) return;
    const source = parsed.data;
    const event = { source, method, params: params as Record<string, unknown> };
    if (this.accept(event)) this.emit(event);
  }

  public async command(
    source: SessionSource, method: string, params: Record<string, unknown>,
  ): Promise<unknown> {
    const generation = this.deliveries;
    const finishRuntime = method === "Runtime.enable" || method === "Runtime.disable"
      ? sessionState.runtimeCommand(source, method === "Runtime.enable") : undefined;
    const sessionGeneration = sessionState.generation(source);
    const delivery = this.delivery(source);
    const oldContexts = method === "Runtime.disable"
      ? sessionState.contexts(source) : [];
    const finish = subscriptionCommand(delivery, method, params);
    let result: unknown;
    try {
      result = await chrome.debugger.sendCommand(source, method, params);
      finish?.(true);
    } catch (error) {
      finish?.(false);
      finishRuntime?.(false);
      throw error;
    }
    const runtimeCommitted = finishRuntime?.(true);
    if (sessionState.generation(source) === sessionGeneration) {
      if (method === "Runtime.disable" && runtimeCommitted) {
        sessionState.runtimeDisabled(source, oldContexts);
      }
      if (method === "Runtime.runIfWaitingForDebugger") sessionState.resumed(source);
    }
    if (generation !== this.deliveries ||
      this.deliveries.get(sourceKey(source)) !== delivery) return result;
    if (method === "Runtime.disable" && runtimeCommitted) {
      this.clearContexts(source, oldContexts, delivery);
    }
    if (method === "Runtime.enable" ||
      (method === "Target.setAutoAttach" && params.autoAttach === true)) {
      for (const event of sessionState.snapshot(source, method)) {
        if (isWorkerAttachment(event) && delivery.pendingReplies > 0) {
          delivery.deferredWorkers = true;
          continue;
        }
        if (this.accept(event)) this.emit({ ...event, replayed: true });
      }
    }
    return result;
  }

  private clearContexts(
    source: SessionSource, expired: readonly StateEvent[], delivery: Delivery,
  ): void {
    const active = sessionState.contexts(source);
    for (const event of expired) {
      if (active.includes(event)) continue;
      const value = z.object({ context: z.object({ id: z.number() }) })
        .parse(event.params);
      if (!active.some((item) =>
        (item.params.context as { id: number }).id === value.context.id)) {
        delivery.contexts.delete(value.context.id);
      }
    }
  }

  private accept(event: StateEvent): boolean {
    if (!LIFECYCLE_EVENTS.has(event.method)) return true;
    const state = this.delivery(event.source);
    const { method, params } = event;
    if (method === "Runtime.executionContextCreated") {
      const result = z.object({ context: z.object({ id: z.number().int() }) })
        .safeParse(params);
      if (!result.success || !state.runtime.accepts()) return false;
      const id = result.data.context.id;
      if (!sessionState.contexts(event.source).some((item) =>
        (item.params.context as { id: number }).id === id)) return false;
      if (state.contexts.has(id)) return false;
      state.contexts.add(id);
    } else if (method === "Runtime.executionContextsCleared") {
      state.contexts.clear();
      state.workerLoaded = false;
      return state.runtime.accepts();
    } else if (method === "Runtime.executionContextDestroyed") {
      const id = params.executionContextId;
      if (typeof id !== "number" || !state.contexts.delete(id)) return false;
      state.workerLoaded = false;
      return true;
    } else if (method === "Inspector.workerScriptLoaded") {
      if (!state.runtime.accepts() || state.workerLoaded ||
        !sessionState.child(event.source)?.workerLoaded) return false;
      state.workerLoaded = true;
    } else if (method === "Target.attachedToTarget") {
      if (typeof params.sessionId !== "string" || !state.targets.accepts()) {
        return false;
      }
      if (!sessionState.child({ tabId: event.source.tabId,
        sessionId: params.sessionId })) {
        return false;
      }
      if (state.sessions.has(params.sessionId)) return false;
      state.sessions.add(params.sessionId);
    } else if (method === "Target.detachedFromTarget") {
      if (typeof params.sessionId !== "string") return false;
      this.clearSource({
        tabId: event.source.tabId, sessionId: params.sessionId,
      });
      return state.sessions.delete(params.sessionId);
    }
    return true;
  }

  private delivery(source: SessionSource): Delivery {
    const key = sourceKey(source);
    if (!this.deliveries.has(key) && [...this.deliveries.keys()]
      .filter((item) => item.startsWith(`${source.tabId}:`)).length >= 129) {
      throw new ToolError("TOOL_ERROR", "Relay session delivery limit exceeded.");
    }
    const state = this.deliveries.get(key) ?? {
      runtime: new RelaySubscription(), targets: new RelaySubscription(),
      contexts: new Set<number>(),
      sessions: new Set<string>(),
      workerLoaded: false,
      pendingReplies: 0,
      deferredWorkers: false,
    };
    this.deliveries.set(key, state);
    return state;
  }

  private clearTab(tabId: number): void {
    for (const key of this.deliveries.keys()) {
      if (key.startsWith(`${tabId}:`)) this.deliveries.delete(key);
    }
  }

  private clearSource(source: SessionSource): void {
    const pending = [source];
    while (pending.length > 0) {
      const next = pending.pop()!;
      const key = sourceKey(next);
      const state = this.deliveries.get(key);
      this.deliveries.delete(key);
      for (const sessionId of state?.sessions ?? []) {
        pending.push({ tabId: source.tabId, sessionId });
      }
    }
  }
}

function sourceKey(source: SessionSource): string {
  return `${source.tabId}:${source.sessionId ?? ""}`;
}

function isWorkerAttachment(event: StateEvent): boolean {
  return event.method === "Target.attachedToTarget" &&
    (event.params.targetInfo as { type?: string } | undefined)?.type === "worker";
}

function subscriptionCommand(
  state: Delivery, method: string, params: Record<string, unknown>,
): ((succeeded: boolean) => void) | undefined {
  if (method === "Runtime.enable") return state.runtime.begin(true);
  if (method === "Runtime.disable") return state.runtime.begin(false);
  if (method === "Target.setAutoAttach") {
    return state.targets.begin(params.autoAttach === true);
  }
  if (method === "Target.attachToTarget") return state.targets.begin(true);
  return undefined;
}

const LIFECYCLE_EVENTS = new Set([
  "Target.attachedToTarget", "Target.detachedFromTarget",
  "Runtime.executionContextCreated", "Runtime.executionContextDestroyed",
  "Runtime.executionContextsCleared",
  "Inspector.workerScriptLoaded",
]);

const INITIALIZATION_COMMANDS = new Set([
  "Page.enable", "Page.getFrameTree", "Page.setLifecycleEventsEnabled",
  "Page.addScriptToEvaluateOnNewDocument", "Page.createIsolatedWorld",
  "Runtime.enable", "Runtime.disable", "Runtime.runIfWaitingForDebugger",
  "Network.enable", "Log.enable", "Target.setAutoAttach",
]);
