import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import {
  discoverFrames, DocumentSchema, DOM_NODE_LIMIT, FRAME_LIMIT,
  FrameTreeSchema, type FrameDescription,
} from "./frame-discovery.js";
import { withFrameTarget } from "./frame-target.js";
import { renderFrames, type FrameText } from "./frame-text-output.js";
import { EvaluationSchema, pageText, PageTextSchema } from "./page-text.js";

const WorldSchema = z.object({ executionContextId: z.number().int().positive() });
const FRAME_ERROR_LIMIT = 1024;
const WORLD_NAME = "mie-page-text";

class FrameTextReader {
  public readonly frames = new Map<string, FrameText>();
  public readonly seen = new Set<string>();
  public omitted = 0;
  public visitedNodes = 0;
  public truncated = false;

  public constructor(private readonly maxChars: number) {}

  public async read(
    target: chrome.debugger.Debuggee,
    expected?: FrameDescription,
  ): Promise<void> {
    const { frameTree: { frame } } = FrameTreeSchema.parse(
      await debuggerManager.command(target, "Page.getFrameTree"),
    );
    if (expected && frame.id !== expected.frameId) {
      throw new ToolError("TOOL_ERROR", "Frame target changed during text read.");
    }
    const main: FrameDescription = {
      frameId: frame.id, parentFrameId: expected?.parentFrameId ?? null,
      url: frame.url, remote: false,
    };
    const { root } = DocumentSchema.parse(await debuggerManager.command(
      target, "DOM.getDocument", { depth: -1, pierce: true },
    ));
    const discovered = discoverFrames(root, main, DOM_NODE_LIMIT - this.visitedNodes);
    this.visitedNodes += discovered.visited;
    this.truncated ||= discovered.truncated;
    for (const description of discovered.frames) {
      await this.readFrame(target, description);
    }
  }

  private async readFrame(
    target: chrome.debugger.Debuggee,
    frame: FrameDescription,
  ): Promise<void> {
    if (this.seen.has(frame.frameId)) return;
    if (this.frames.size >= FRAME_LIMIT
      || (frame.remote && this.visitedNodes >= DOM_NODE_LIMIT)) {
      this.seen.add(frame.frameId);
      this.omitted += 1;
      return;
    }
    if (frame.remote) {
      try {
        await withFrameTarget(frame.frameId, (remote) => this.read(remote, frame));
      } catch (error) {
        this.recordError(frame, error);
      }
      return;
    }
    this.seen.add(frame.frameId);
    try {
      const world = WorldSchema.parse(await debuggerManager.command(
        target, "Page.createIsolatedWorld",
        { frameId: frame.frameId, worldName: WORLD_NAME },
      ));
      const response = EvaluationSchema.parse(await debuggerManager.command(
        target, "Runtime.evaluate", {
          contextId: world.executionContextId,
          expression: `(${pageText.toString()})(${this.maxChars})`, returnByValue: true,
        },
      ));
      if (response.exceptionDetails) {
        throw new Error(response.exceptionDetails.exception?.description
          ?? response.exceptionDetails.text ?? "Frame text evaluation failed.");
      }
      const page = PageTextSchema.parse(response.result?.value);
      this.frames.set(frame.frameId, { frameId: frame.frameId,
        parentFrameId: frame.parentFrameId, ...page,
        truncated: page.truncated ?? false });
    } catch (error) {
      this.recordError(frame, error);
    }
  }

  private recordError(frame: FrameDescription, error: unknown): void {
    this.seen.add(frame.frameId);
    const previous = this.frames.get(frame.frameId);
    const message = error instanceof Error ? error.message : String(error);
    this.frames.set(frame.frameId, {
      frameId: frame.frameId, parentFrameId: frame.parentFrameId,
      title: "", url: frame.url, sourceTag: "", text: "", truncated: false,
      ...previous,
      error: [previous?.error, message].filter(Boolean).join("; ")
        .slice(0, FRAME_ERROR_LIMIT),
    });
  }
}

export async function getFrameText(tabId: number, maxChars: number) {
  await debuggerManager.ensureAttached(tabId);
  const reader = new FrameTextReader(maxChars);
  await reader.read({ tabId });
  await chrome.tabs.get(tabId);
  if (!await debuggerManager.isAttached(tabId)) {
    throw new ToolError("TOOL_ERROR", "Debugger detached during frame text read.");
  }
  return renderFrames([...reader.frames.values()], reader.omitted,
    reader.truncated, maxChars);
}
