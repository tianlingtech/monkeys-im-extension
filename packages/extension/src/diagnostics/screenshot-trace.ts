import { z } from "zod";
import { TOOL_DEFS_VERSION } from "@mie/tool-defs/protocol";
import type { ComputerInputSchema, ScreenshotDiagnosticsInputSchema }
  from "@mie/tool-defs/schemas";
import { CdpTimeoutError, type CommandEvent } from "../debugger.js";
import { ToolError, toToolError } from "../errors.js";
import { screenshotContext } from "./screenshot-context.js";
import type { ScreenshotRecord } from "./screenshot-record.js";
import { ScreenshotStore, type DiagnosticToken } from "./screenshot-store.js";

const workerId = crypto.randomUUID();
const workerStartedAt = Date.now();
const DetachSchema = z.object({ tabId: z.number().int().positive(),
  sessionId: z.string().optional() });
export const screenshotStore = new ScreenshotStore();
type Input = z.infer<typeof ComputerInputSchema>;
const elapsed = (start: number) => Math.max(0, performance.now() - start);

function extensionVersion(): string {
  try { return chrome.runtime.getManifest().version; }
  catch { return "unavailable"; }
}

export class ScreenshotTrace {
  private readonly requestedAt = Date.now();
  private readonly requestedMono = performance.now();
  private sentMono = 0;
  private timedOut = false;
  private finished = false;
  private readonly token: DiagnosticToken;

  public constructor(private readonly tabId: number, input: Input) {
    this.token = screenshotStore.create({ diagnosticId: crypto.randomUUID(),
      tabId, workerId, workerStartedAt, requestedAt: this.requestedAt,
      extensionVersion: extensionVersion(), toolDefsVersion: TOOL_DEFS_VERSION,
      chromeVersionHint: globalThis.navigator?.userAgent.match(/Chrome\/([\d.]+)/)
        ?.[1]?.slice(0, 40) ?? null,
      input: { format: input.format ?? "png", quality: input.quality,
        scale: input.scale ?? 1, clip: input.clip },
      callerOutcome: "pending", cdpOutcome: "not_sent" });
  }

  public async before(): Promise<void> {
    this.update({ before: await screenshotContext(this.tabId) });
  }

  public prepared(viewport: ScreenshotRecord["viewport"],
    captureParams: ScreenshotRecord["captureParams"]): void {
    this.update({ viewport, captureParams });
  }

  public readonly command = (event: CommandEvent): void => {
    const at = Date.now();
    if (event === "sent") {
      this.sentMono = performance.now();
      this.update({ cdpSentAt: at, cdpOutcome: "pending" });
    } else if (event === "timeout") {
      this.timedOut = true;
      this.update({ cdpTimedOutAt: at });
    } else {
      this.update({ cdpOutcome: event, cdpFinishedAt: at,
        cdpElapsedMs: elapsed(this.sentMono), cdpLate: this.timedOut || this.finished });
    }
  };

  public finish(error?: unknown): void {
    this.finished = true;
    const failure = error === undefined ? undefined : toToolError(error);
    const timeout = this.timedOut || failure?.cause instanceof CdpTimeoutError;
    this.update({ callerFinishedAt: Date.now(),
      callerElapsedMs: elapsed(this.requestedMono),
      callerOutcome: failure ? timeout ? "timeout" : "error" : "success",
      ...(failure ? { errorKind: timeout ? "timeout" as const
        : failure.code === "TAB_GONE" ? "tab_gone" as const : "other" as const } : {}) });
    void screenshotContext(this.tabId).then((after) => this.update({ after }), () => {
      this.update({ after: { status: "unavailable", at: Date.now() } });
    });
  }

  public metadata() { return screenshotStore.metadata(this.token); }

  public failure(error: unknown): ToolError {
    const original = toToolError(error);
    return new ToolError(original.code, original.message,
      { cause: original, data: this.metadata() });
  }

  private update(patch: Partial<ScreenshotRecord>): void {
    screenshotStore.update(this.token, patch);
  }
}

export async function startScreenshotTrace(input: Input): Promise<ScreenshotTrace> {
  await screenshotStore.ready();
  const trace = new ScreenshotTrace(input.tabId, input);
  await trace.before();
  return trace;
}

export async function screenshotDiagnostics(
  input: z.infer<typeof ScreenshotDiagnosticsInputSchema>,
): Promise<Record<string, unknown>> {
  return input.action === "clear" ? screenshotStore.clear()
    : screenshotStore.read(input, workerId);
}

chrome.tabs.onRemoved.addListener((tabId) => {
  screenshotStore.lifecycle(tabId, workerId, "tabRemovedAt");
});
chrome.debugger.onDetach.addListener((source) => {
  const parsed = DetachSchema.safeParse(source);
  if (parsed.success && parsed.data.sessionId === undefined) {
    screenshotStore.lifecycle(parsed.data.tabId, workerId, "debuggerDetachedAt");
  }
});
