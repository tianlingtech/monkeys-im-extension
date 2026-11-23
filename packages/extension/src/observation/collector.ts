import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { ObservationBuffer } from "./buffer.js";
import { NetworkActivity, type IdleExclusions } from "./network-activity.js";
import { NetworkBuffer } from "./network-buffer.js";
import { sessionState } from "./session-state.js";
import { childSessions } from "./child-sessions.js";
import type { ChildSource } from "./child-source.js";
import { observationHistory } from "./history-store.js";
import {
  parseConsole,
  type ConsoleEntry, type NetworkEntry,
} from "./events.js";

type Kind = "console" | "network";
const DOMAINS = { console: "Runtime.enable", network: "Network.enable" };
const DIAGNOSTIC_EVENT_LIMIT = 5;
const DIAGNOSTIC_ISSUE_LIMIT = 5;
const SourceSchema = z.object({
  tabId: z.number().int().positive(),
  sessionId: z.string().optional(),
});
const CONSOLE_EVENTS = new Set([
  "Runtime.consoleAPICalled", "Runtime.exceptionThrown",
]);
const NETWORK_EVENTS = new Set([
  "Page.frameNavigated",
  "Network.requestWillBeSent", "Network.responseReceived",
  "Network.loadingFinished", "Network.loadingFailed",
  "Network.requestWillBeSentExtraInfo", "Network.responseReceivedExtraInfo",
]);

class TabObservation {
  public readonly captureId = crypto.randomUUID();
  public console = new ObservationBuffer<ConsoleEntry>();
  public network = new NetworkBuffer();
  public activity = new NetworkActivity();
  public readonly enabled = new Set<Kind>();
  public readonly pending = new Map<Kind, Promise<void>>();
}

export class ObservationCollector {
  private readonly tabs = new Map<number, TabObservation>();

  public constructor() {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      this.onEvent(source, method, params);
    });
    debuggerManager.onDetached((tabId) => this.tabs.delete(tabId));
    chrome.tabs.onRemoved.addListener((tabId) => this.tabs.delete(tabId));
  }

  public async observe(
    tabId: number, kind: Kind, includeSubSessions = false,
  ): Promise<TabObservation> {
    await observationHistory.ready();
    await debuggerManager.ensureAttached(tabId);
    const state = this.tabs.get(tabId) ?? new TabObservation();
    this.tabs.set(tabId, state);
    const pending = state.pending.get(kind);
    if (pending) {
      await pending;
    } else if (!state.enabled.has(kind)) {
      const ready = this.enable(tabId, state, kind);
      state.pending.set(kind, ready);
      try {
        await ready;
      } finally {
        state.pending.delete(kind);
      }
    }
    this.assertCurrent(tabId, state);
    if (includeSubSessions) {
      await childSessions.observe(tabId, kind);
      this.assertCurrent(tabId, state);
    }
    return state;
  }

  public async networkActivity(tabId: number, exclusions?: IdleExclusions) {
    const state = await this.observe(tabId, "network");
    const watcher = state.activity.watch(exclusions);
    return {
      snapshot: () => {
        this.assertCurrent(tabId, state);
        return watcher.snapshot();
      },
      pendingRequests: () => {
        this.assertCurrent(tabId, state);
        return watcher.pendingRequests();
      },
      dispose: watcher.dispose,
    };
  }

  public async networkRequest(tabId: number, requestId: string, sessionId?: string) {
    const state = await this.observe(tabId, "network");
    const matches = (item: NetworkEntry) => item.requestId === requestId &&
      item.source?.sessionId === sessionId;
    const entry = state.network.entries.filter(matches)
      .at(-1);
    if (!entry) {
      throw new ToolError("TOOL_ERROR", "Network request not found or expired.");
    }
    if (entry.source) childSessions.assertCurrent(tabId, entry.source, "network");
    const captureId = entry.capture?.id;
    const currentEntry = () => {
      this.assertCurrent(tabId, state);
      if (entry.source) childSessions.assertCurrent(tabId, entry.source, "network");
      const current = state.network.entries.filter(matches).at(-1);
      if (!current || !captureId || current.capture?.id !== captureId) {
        throw new ToolError("TOOL_ERROR", "Network request expired during detail read.");
      }
      return current;
    };
    return { entry, assertCurrent: currentEntry };
  }

  private assertCurrent(tabId: number, state: TabObservation): void {
    if (this.tabs.get(tabId) !== state) {
      throw new ToolError("TOOL_ERROR", "Observation ended during initialization.");
    }
  }

  private async enable(
    tabId: number,
    state: TabObservation,
    kind: Kind,
  ): Promise<void> {
    try {
      await debuggerManager.ensureAttached(tabId);
      this.assertCurrent(tabId, state);
      state.enabled.add(kind);
      const finish = kind === "console"
        ? sessionState.runtimeCommand({ tabId }, true) : undefined;
      try {
        if (kind === "network") {
          await debuggerManager.send(tabId, "Page.enable");
          this.assertCurrent(tabId, state);
        }
        await debuggerManager.send(tabId, DOMAINS[kind]);
        finish?.(true);
      } catch (error) {
        finish?.(false);
        throw error;
      }
      await debuggerManager.isAttached(tabId);
      this.assertCurrent(tabId, state);
    } catch (error) {
      state.enabled.delete(kind);
      if (kind === "console") {
        state.console = new ObservationBuffer<ConsoleEntry>();
      } else {
        state.network = new NetworkBuffer();
        state.activity = new NetworkActivity();
      }
      if (state.enabled.size === 0 && state.pending.size <= 1) {
        if (this.tabs.get(tabId) === state) {
          this.tabs.delete(tabId);
        }
      }
      throw error;
    }
  }

  private onEvent(source: unknown, method: string, params: unknown): void {
    const parsed = SourceSchema.safeParse(source);
    const kind = CONSOLE_EVENTS.has(method) ? "console"
      : NETWORK_EVENTS.has(method) ? "network" : undefined;
    if (!kind) return;
    if (parsed.success && parsed.data.sessionId === undefined) {
      this.collect(parsed.data.tabId, kind, method, params);
    } else {
      for (const owner of childSessions.sources(source, kind)) {
        this.collect(owner.tabId, kind, method, params, owner.source);
      }
    }
  }

  private collect(
    tabId: number, kind: Kind, method: string, params: unknown, source?: ChildSource,
  ): void {
    const state = this.tabs.get(tabId);
    if (!state || !kind || !state.enabled.has(kind)) {
      return;
    }
    try {
      if (kind === "console") {
        const entry = { ...parseConsole(method, params),
          ...(source ? { source } : {}) };
        state.console.append(entry);
        this.recordHistory(tabId, state, kind, entry);
      } else {
        if (!source) state.activity.collect(method, params);
        if (method === "Page.frameNavigated") return;
        for (const entry of state.network.collect(method, params, source)) {
          this.recordHistory(tabId, state, kind, entry);
        }
      }
    } catch (error) {
      if (!(error instanceof z.ZodError)) {
        throw error;
      }
      state[kind].invalidEvents += 1;
      if (state[kind].invalidEvents <= DIAGNOSTIC_EVENT_LIMIT) {
        console.warn("Invalid observation event.", {
          tabId, kind, method,
          invalidEvents: state[kind].invalidEvents,
          logLimit: DIAGNOSTIC_EVENT_LIMIT,
          issues: error.issues.slice(0, DIAGNOSTIC_ISSUE_LIMIT)
            .map(({ code, path }) => ({ code, path })),
          omittedIssues: Math.max(0, error.issues.length - DIAGNOSTIC_ISSUE_LIMIT),
        });
      }
    }
  }

  private recordHistory(
    tabId: number, state: TabObservation, kind: Kind, entry: ConsoleEntry | NetworkEntry,
  ): void {
    if (state.pending.has(kind)) return;
    if (entry.source && !childSessions.isReady(tabId, entry.source, kind)) return;
    observationHistory.record(state.captureId, tabId, kind, entry);
  }

}

export const observationCollector = new ObservationCollector();
