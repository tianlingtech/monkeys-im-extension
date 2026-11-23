import type { z } from "zod";

import { NavigateInputSchema } from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { ToolError, toToolError } from "../errors.js";

import { captureBeforeNavigation } from "./capture-before-navigation.js";

interface LifecycleWaiter {
  dispose(): void;
  promise: Promise<void>;
}

const DEFAULT_NAVIGATION_TIMEOUT_MS = 30_000;
const NAVIGATION_TIMEOUT_MARGIN_MS = 500;

function createLifecycleWaiter(
  tabId: number,
  waitUntil: "load" | "domcontentloaded",
  timeoutMs: number | undefined,
): LifecycleWaiter {
  let resolvePromise: () => void;
  let rejectPromise: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  let disposed = false;
  const budgetMs = Math.max(
    1,
    (timeoutMs ?? DEFAULT_NAVIGATION_TIMEOUT_MS) - NAVIGATION_TIMEOUT_MARGIN_MS,
  );
  const timer = setTimeout(() => {
    rejectWaiter(
      new ToolError(
        "TOOL_ERROR",
        `Navigation did not reach ${waitUntil} within its timeout budget.`,
      ),
    );
  }, budgetMs);
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    clearTimeout(timer);
    chrome.debugger.onEvent.removeListener(onEvent);
    chrome.debugger.onDetach.removeListener(onDetach);
    chrome.tabs.onRemoved.removeListener(onRemoved);
    chrome.tabs.onUpdated.removeListener(onUpdated);
  };
  const resolveWaiter = (): void => {
    if (disposed) {
      return;
    }
    dispose();
    resolvePromise();
  };
  const rejectWaiter = (error: Error): void => {
    if (disposed) {
      return;
    }
    dispose();
    rejectPromise(error);
  };
  const onEvent = (
    source: chrome.debugger.Debuggee,
    eventMethod: string,
  ): void => {
    if (
      waitUntil === "domcontentloaded" &&
      source.tabId === tabId &&
      eventMethod === "Page.domContentEventFired"
    ) {
      resolveWaiter();
    }
  };
  const onUpdated = (
    updatedTabId: number,
    changeInfo: { status?: "loading" | "complete" | "unloaded" },
  ): void => {
    if (
      waitUntil === "load" &&
      updatedTabId === tabId &&
      changeInfo.status === "complete"
    ) {
      resolveWaiter();
    }
  };
  const onDetach = (source: chrome.debugger.Debuggee): void => {
    if (source.tabId === tabId) {
      rejectWaiter(
        new ToolError("TOOL_ERROR", "Debugger detached during navigation."),
      );
    }
  };
  const onRemoved = (removedTabId: number): void => {
    if (removedTabId === tabId) {
      rejectWaiter(new ToolError("TAB_GONE", "The target tab was closed."));
    }
  };
  chrome.debugger.onEvent.addListener(onEvent);
  chrome.debugger.onDetach.addListener(onDetach);
  chrome.tabs.onRemoved.addListener(onRemoved);
  chrome.tabs.onUpdated.addListener(onUpdated);
  return { dispose, promise };
}

export async function navigate(
  input: z.infer<typeof NavigateInputSchema>,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  await captureBeforeNavigation(input.tabId, input);
  await debuggerManager.send(input.tabId, "Page.enable");
  const waiter = createLifecycleWaiter(input.tabId, input.waitUntil, timeoutMs);
  try {
    await Promise.all([
      chrome.tabs.update(input.tabId, { url: input.url }),
      waiter.promise,
    ]);
    const tab = await chrome.tabs.get(input.tabId);
    return {
      tabId: input.tabId,
      url: tab.url ?? input.url,
      title: tab.title ?? "",
    };
  } catch (error) {
    waiter.dispose();
    throw toToolError(error);
  }
}
