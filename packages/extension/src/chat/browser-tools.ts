import { z } from "zod";
import { ApprovalDescriptionSchema } from "./protocol.js";
import { TOOL_DEFINITION_MAP, type ToolName } from "@mie/tool-defs/schemas";
import { TOOL_HANDLERS } from "../tools/index.js";
import { withToolActivity } from "../tools/tab-activity.js";
import { isManagedTab } from "../tools/tabs.js";
import { safeChatText, safeToolOutput } from "./privacy.js";
import { withCredentialMasks } from "./screenshot-mask.js";

export const BROWSER_TOOL_NAMES = [
  "mie_tabs_context",
  "mie_tabs_create",
  "mie_tabs_close",
  "mie_navigate",
  "mie_read_page",
  "mie_get_page_text",
  "mie_find",
  "mie_computer",
  "mie_form_input",
] as const;
export const BrowserToolNameSchema = z.enum(BROWSER_TOOL_NAMES);
export type BrowserToolName = z.infer<typeof BrowserToolNameSchema>;
const ArgsSchema = z.record(z.string(), z.unknown());
const InputEnvelopeSchema = z.object({
  approvalDescription: ApprovalDescriptionSchema.optional(),
}).catchall(z.unknown());
const TabSchema = z
  .object({
    id: z.number().int().positive(),
    url: z.string(),
    title: z.string().optional(),
  })
  .passthrough();
const FORBIDDEN_FIELDS = new Set([
  "profile",
  "sessionId",
  "mineOnly",
  "includeClosed",
  "captureNetwork",
  "captureConsole",
  "savePath",
  "overwrite",
]);
const CloseSchema = z
  .object({ tabIds: z.array(z.number().int().positive()).min(1).max(100) })
  .strict();

export function browserUrlAllowed(raw: string, blank = false): boolean {
  if (blank && raw === "about:blank") return true;
  try {
    const url = new URL(raw);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !/\/(?:api\/cli-auth|account\/(?:cli-auth|mie-auth))(?:\/|$)/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function browserArgs(
  name: BrowserToolName,
  raw: unknown,
): Record<string, unknown> {
  const args = ArgsSchema.parse(raw);
  if (Object.keys(args).some((key) => FORBIDDEN_FIELDS.has(key))) {
    throw new Error("Browser tool contains forbidden scope or file fields.");
  }
  if (name === "mie_tabs_context") return z.object({}).strict().parse(args);
  if (name === "mie_tabs_close") return CloseSchema.parse(args);
  const localName = name.slice(4) as ToolName;
  const definition = TOOL_DEFINITION_MAP.get(localName);
  if (!definition) throw new Error("Unknown browser tool.");
  const parsed = ArgsSchema.parse(definition.inputSchema.parse(args));
  if (
    parsed.url !== undefined &&
    (typeof parsed.url !== "string" || !browserUrlAllowed(parsed.url))
  )
    throw new Error("Only HTTP(S) URLs are allowed.");
  if (
    (name === "mie_read_page" || name === "mie_get_page_text") &&
    typeof parsed.maxChars === "number" &&
    parsed.maxChars > 50_000
  ) {
    throw new Error("Browser reads are limited to 50000 characters.");
  }
  return parsed;
}

export function isReadOnlyBrowserTool(
  name: BrowserToolName,
  args: Record<string, unknown>,
): boolean {
  return ["mie_tabs_context", "mie_read_page", "mie_get_page_text", "mie_find"]
    .includes(name) || (name === "mie_computer" && args.action === "screenshot");
}

type ApproveAction = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  description?: string,
) => Promise<void>;

export class BrowserScope {
  readonly sessionId = crypto.randomUUID();
  private readonly allowed = new Set<number>();
  private readonly created = new Set<number>();
  private contextDiscovered = false;
  private contextDelivered = false;

  async shareCurrent(windowId: number): Promise<void> {
    const [raw] = await chrome.tabs.query({ active: true, windowId });
    if (!raw) return;
    const tab = TabSchema.parse(raw);
    if (browserUrlAllowed(tab.url)) this.allowed.add(tab.id);
  }

  clear(): void {
    this.allowed.clear();
    this.created.clear();
    this.contextDiscovered = false;
    this.contextDelivered = false;
  }

  beginModelStep(): void {
    this.contextDelivered = this.contextDiscovered;
  }

  async execute(
    name: BrowserToolName,
    raw: unknown,
    signal: AbortSignal,
    vision: boolean,
    approve?: ApproveAction,
  ): Promise<Record<string, unknown>> {
    signal.throwIfAborted();
    const { approvalDescription, ...inputArgs } = InputEnvelopeSchema.parse(raw);
    const args = browserArgs(name, inputArgs);
    if (name === "mie_tabs_context") return await this.context();
    if (name === "mie_tabs_create" && !this.contextDelivered) {
      throw new Error(
        "Call mie_tabs_context and evaluate its result in a later model step " +
        "before opening a new tab. " +
        "Read and reuse a matching authorized page, including its current path, " +
        "unless a separate new tab is needed for the user's request.",
      );
    }
    if (name === "mie_computer" && args.action === "screenshot" && !vision) {
      throw new Error("Selected model cannot read images. Use mie_read_page.");
    }
    const ids =
      name === "mie_tabs_close"
        ? CloseSchema.parse(args).tabIds
        : name === "mie_tabs_create"
          ? []
          : [z.number().int().positive().parse(args.tabId)];
    for (const id of ids) await this.assertTab(id);
    signal.throwIfAborted();
    const localName = name.slice(4) as ToolName;
    const handler = TOOL_HANDLERS.get(localName);
    if (!handler) throw new Error("Browser tool is unavailable.");
    const input =
      name === "mie_tabs_create" ? { ...args, sessionId: this.sessionId } : args;
    if (!isReadOnlyBrowserTool(name, args)) {
      if (!approve) throw new Error("Browser action requires user approval.");
      const urls = await Promise.all(ids.map(async (id) =>
        TabSchema.parse(await chrome.tabs.get(id)).url));
      await approve(name, { ...args, targetUrls: urls }, signal, approvalDescription);
      signal.throwIfAborted();
      for (const [index, id] of ids.entries()) {
        await this.assertTab(id);
        if (TabSchema.parse(await chrome.tabs.get(id)).url !== urls[index]) {
          throw new Error("Page changed while awaiting approval. Request it again.");
        }
      }
    }
    const operation = () => {
      signal.throwIfAborted();
      return withToolActivity(
        localName,
        input,
        30_000,
        () => handler(input, { timeoutMs: 30_000 }),
        isManagedTab,
      );
    };
    const result =
      name === "mie_computer" && args.action === "screenshot"
        ? await withCredentialMasks(z.number().parse(args.tabId), operation)
        : await operation();
    if (name === "mie_tabs_create") {
      const tabId = z.number().int().positive().parse(result.tabId);
      this.allowed.add(tabId);
      this.created.add(tabId);
    }
    signal.throwIfAborted();
    if (name === "mie_computer" && args.action === "screenshot") {
      const screenshot = z
        .object({
          base64: z.string(),
          width: z.number().positive(),
          height: z.number().positive(),
          mimeType: z.enum(["image/png", "image/jpeg"]),
          screenshotViewport: z.object({
            x: z.number(),
            y: z.number(),
            width: z.number().positive(),
            height: z.number().positive(),
          }),
        })
        .parse(result);
      const view = screenshot.screenshotViewport;
      return {
        ...screenshot,
        coordinateMapping: {
          origin: { x: view.x, y: view.y },
          cssPixelsPerImagePixel: {
            x: view.width / screenshot.width,
            y: view.height / screenshot.height,
          },
        },
      };
    }
    return safeToolOutput(result);
  }

  private async assertTab(id: number): Promise<void> {
    if (!this.allowed.has(id))
      throw new Error("Tab is not shared with this conversation.");
    const tab = TabSchema.parse(await chrome.tabs.get(id));
    if (!browserUrlAllowed(tab.url, this.created.has(id))) {
      throw new Error("This browser page cannot be accessed.");
    }
  }

  private async context(): Promise<Record<string, unknown>> {
    const tabs: { id: number; title: string; url: string }[] = [];
    for (const id of this.allowed) {
      try {
        await this.assertTab(id);
        const tab = TabSchema.parse(await chrome.tabs.get(id));
        tabs.push({
          id,
          title: safeChatText(tab.title ?? ""),
          url: safeChatText(tab.url),
        });
      } catch (error) {
        this.allowed.delete(id);
        console.warn("Shared browser tab unavailable.", {
          reason: safeChatText(error instanceof Error ? error.message : "Invalid tab."),
        });
      }
    }
    this.contextDiscovered = true;
    return { tabs };
  }
}
