import { z } from "zod";
import { ScreenshotContextSchema, type ScreenshotContext } from "./screenshot-record.js";

export const CONTEXT_WAIT_MS = 100;
const TabSchema = z.object({
  active: z.boolean().optional(), discarded: z.boolean().optional(),
  frozen: z.boolean().optional(),
  status: z.enum(["loading", "complete", "unloaded"]).optional(),
  windowId: z.number().int().optional(),
});
const WindowSchema = z.object({
  focused: z.boolean().optional(),
  state: z.enum(["normal", "minimized", "maximized", "fullscreen",
    "locked-fullscreen"]).optional(),
  width: z.number().int().optional(), height: z.number().int().optional(),
});

async function sample(tabId: number): Promise<ScreenshotContext> {
  const at = Date.now();
  try {
    const tab = TabSchema.parse(await chrome.tabs.get(tabId));
    try {
      const window = tab.windowId === undefined ? undefined
        : WindowSchema.parse(await chrome.windows.get(tab.windowId));
      return ScreenshotContextSchema.parse({ status: "ok", at, tab, window });
    } catch { return { status: "unavailable", at, tab }; }
  } catch { return { status: "unavailable", at }; }
}

export async function screenshotContext(tabId: number): Promise<ScreenshotContext> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const at = Date.now();
  try {
    return await Promise.race([sample(tabId), new Promise<ScreenshotContext>((resolve) => {
      timer = setTimeout(() => resolve({ status: "timeout", at }), CONTEXT_WAIT_MS);
    })]);
  } finally { clearTimeout(timer); }
}
