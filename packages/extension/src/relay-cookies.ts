import { z } from "zod";
import { debuggerManager } from "./debugger.js";
import { ToolError } from "./errors.js";

const ContextSchema = z.object({ browserContextId: z.string().min(1).optional() })
  .strict();
const SetSchema = ContextSchema.extend({
  cookies: z.array(z.record(z.string(), z.unknown())),
});
const TargetInfoSchema = z.object({ targetInfo: z.object({
  browserContextId: z.string().min(1).optional(),
}) });
const METHODS: Record<string, string> = {
  "Storage.getCookies": "Network.getAllCookies",
  "Storage.setCookies": "Network.setCookies",
  "Storage.clearCookies": "Network.clearBrowserCookies",
};

export function isRelayCookieMethod(method: string): boolean {
  return Object.hasOwn(METHODS, method);
}

export async function relayCookies(
  target: { tabId: number; sessionId?: string }, method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  if (target.sessionId) {
    throw new ToolError("TOOL_ERROR", "Cookie commands require a tab session.");
  }
  const parsed = (method === "Storage.setCookies" ? SetSchema : ContextSchema)
    .safeParse(params);
  if (!parsed.success) {
    throw new ToolError("TOOL_ERROR", "Invalid relay cookie parameters.");
  }
  const { browserContextId, ...cookieParams } = parsed.data;
  if (browserContextId !== undefined) {
    const info = TargetInfoSchema.parse(await debuggerManager.command(
      target, "Target.getTargetInfo", {},
    ));
    if (info.targetInfo.browserContextId !== browserContextId) {
      throw new ToolError("TOOL_ERROR", "Cookie browser context does not match this profile.");
    }
  }
  // Storage on a tab can resolve Chrome's default profile instead of the tab's.
  return await debuggerManager.command(target, METHODS[method]!, cookieParams);
}
