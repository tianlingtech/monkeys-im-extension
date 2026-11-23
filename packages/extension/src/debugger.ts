import { z } from "zod";

import { ToolError, toToolError } from "./errors.js";
import { tabLifecycleStore } from "./diagnostics/tab-lifecycle.js";

export const CDP_VERSION = "1.3";
const CDP_TIMEOUT_MS = 20_000;
export type CommandEvent = "sent" | "success" | "error" | "timeout";
export type CommandObserver = (event: CommandEvent) => void;
export class CdpTimeoutError extends Error {}

function observe(observer: CommandObserver | undefined, event: CommandEvent): void {
  try { observer?.(event); } catch {
    console.warn("CDP diagnostic observer failed.", { event });
  }
}
const DetachSourceSchema = z.object({
  tabId: z.number().int().positive(),
  sessionId: z.string().optional(),
});

async function withTimeout<T>(promise: Promise<T>, label: string,
  observer?: CommandObserver): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      observe(observer, "timeout");
      reject(new CdpTimeoutError(`${label} timed out after ${CDP_TIMEOUT_MS}ms.`));
    }, CDP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export class DebuggerManager {
  private readonly attaching = new Map<number, Promise<void>>();
  private readonly focusEnabledTabs = new Set<number>();
  private readonly detachedListeners = new Set<(tabId: number) => void>();

  public constructor() {
    chrome.debugger.onDetach.addListener((source) => {
      const parsed = DetachSourceSchema.safeParse(source);
      if (parsed.success && parsed.data.sessionId === undefined) {
        this.attaching.delete(parsed.data.tabId);
        this.invalidate(parsed.data.tabId);
      }
    });
  }

  public async ensureAttached(tabId: number): Promise<void> {
    const existing = this.attaching.get(tabId);
    if (existing) {
      await existing;
      return;
    }
    const attach: Promise<void> = this.attachIfNeeded(
      tabId, () => this.attaching.get(tabId) === attach,
    ).finally(() => {
      if (this.attaching.get(tabId) === attach) this.attaching.delete(tabId);
    });
    this.attaching.set(tabId, attach);
    await attach;
  }

  public onDetached(listener: (tabId: number) => void): () => void {
    this.detachedListeners.add(listener);
    return () => this.detachedListeners.delete(listener);
  }

  public async isAttached(tabId: number): Promise<boolean> {
    const targets = await chrome.debugger.getTargets();
    const attached = targets.some(
      (target) => target.tabId === tabId && target.attached,
    );
    if (!attached && this.focusEnabledTabs.has(tabId)) this.invalidate(tabId);
    return attached;
  }

  public async detach(tabId: number): Promise<void> {
    await chrome.debugger.detach({ tabId });
    this.attaching.delete(tabId);
    this.invalidate(tabId);
  }

  public async release(tabId: number): Promise<void> {
    const attaching = this.attaching.get(tabId);
    if (attaching) {
      try {
        await attaching;
      } catch (error) {
        console.error("Managed tab attachment failed before release.", error);
      }
    }
    if (await this.isAttached(tabId)) {
      await this.detach(tabId);
    } else {
      this.invalidate(tabId);
    }
  }

  private invalidate(tabId: number): void {
    this.focusEnabledTabs.delete(tabId);
    for (const listener of this.detachedListeners) listener(tabId);
  }

  public async send<T>(
    tabId: number,
    method: string,
    commandParams: Record<string, unknown> = {},
    observer?: CommandObserver,
  ): Promise<T> {
    await this.ensureAttached(tabId);
    return await this.command({ tabId }, method, commandParams, observer);
  }

  public async command<T>(
    target: chrome.debugger.Debuggee,
    method: string,
    commandParams: Record<string, unknown> = {},
    observer?: CommandObserver,
  ): Promise<T> {
    try {
      observe(observer, "sent");
      const pending = this.sendObserved(target, method, commandParams, observer);
      return (await withTimeout(
        pending,
        `CDP ${method}`,
        observer,
      )) as T;
    } catch (error) {
      throw toToolError(error);
    }
  }

  private sendObserved(target: chrome.debugger.Debuggee, method: string,
    params: Record<string, unknown>, observer?: CommandObserver): Promise<unknown> {
    try {
      const pending = chrome.debugger.sendCommand(target, method, params);
      if (observer) void pending.then(() => observe(observer, "success"),
        () => observe(observer, "error"));
      return pending;
    } catch (error) {
      observe(observer, "error");
      throw error;
    }
  }

  private async attachIfNeeded(
    tabId: number,
    isCurrent: () => boolean,
  ): Promise<void> {
    await this.ensureTabExists(tabId);
    const attached = await this.isAttached(tabId);
    this.assertCurrentAttach(isCurrent);
    if (attached && this.focusEnabledTabs.has(tabId)) {
      return;
    }
    if (!attached) {
      try {
        await chrome.debugger.attach({ tabId }, CDP_VERSION);
        this.assertCurrentAttach(isCurrent);
      } catch (error) {
        throw toToolError(error);
      }
    }
    try {
      await withTimeout(
        chrome.debugger.sendCommand(
          { tabId },
          "Emulation.setFocusEmulationEnabled",
          { enabled: true },
        ),
        "CDP Emulation.setFocusEmulationEnabled",
      );
      this.assertCurrentAttach(isCurrent);
      this.focusEnabledTabs.add(tabId);
      tabLifecycleStore.record({ event: "debugger_attached", tabId });
    } catch (error) {
      if (!isCurrent()) throw toToolError(error);
      await this.detachAfterFailedSetup(tabId, error);
    }
  }

  private assertCurrentAttach(isCurrent: () => boolean): void {
    if (!isCurrent()) {
      throw new ToolError("TOOL_ERROR", "Debugger attachment ended during setup.");
    }
  }

  private async ensureTabExists(tabId: number): Promise<void> {
    try {
      await chrome.tabs.get(tabId);
    } catch (error) {
      throw new ToolError("TAB_GONE", "The target tab no longer exists.", {
        cause: error,
      });
    }
  }

  private async detachAfterFailedSetup(
    tabId: number,
    setupError: unknown,
  ): Promise<never> {
    try {
      await this.detach(tabId);
    } catch (detachError) {
      throw new ToolError(
        "TOOL_ERROR",
        "Debugger focus setup and cleanup both failed.",
        { cause: new AggregateError([setupError, detachError]) },
      );
    }
    throw toToolError(setupError);
  }
}

export const debuggerManager = new DebuggerManager();
