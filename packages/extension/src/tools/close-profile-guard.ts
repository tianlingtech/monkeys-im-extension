import { z } from "zod";
import { observeManagedTab, tabLifecycleStore } from "../diagnostics/tab-lifecycle.js";

const BrowserTabSchema = z.object({
  id: z.number().int().nonnegative(),
  windowId: z.number().int().nonnegative(),
});

export async function preserveProfileWindow(
  tabIds: number[], signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const tabs = BrowserTabSchema.array().parse(await chrome.tabs.query({}));
  signal?.throwIfAborted();
  const closing = new Set(tabIds);
  if (!tabs.length || tabs.some((tab) => !closing.has(tab.id))) return;
  const preserved = BrowserTabSchema.parse(await chrome.tabs.create({
    windowId: tabs[0]!.windowId,
    url: "about:blank",
    active: false,
  }));
  if (closing.has(preserved.id)) {
    throw new Error("Chrome did not create a replacement tab before closure.");
  }
  observeManagedTab({ ...preserved, url: "about:blank", active: false }, false);
  tabLifecycleStore.record({ event: "preserved_tab", tabId: preserved.id,
    windowId: preserved.windowId });
}
