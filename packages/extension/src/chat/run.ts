import { BrowserScope, BROWSER_TOOL_NAMES } from "./browser-tools.js";
import type { MonkeysApi } from "./api.js";
import { chatError } from "./privacy.js";
import type { ChatEvent, ChatModel } from "./protocol.js";
import { readSse } from "./sse.js";
import { StreamMessage, type PendingTool, type WireMessage } from "./stream-message.js";
import type { UploadedFile } from "./upload.js";
import { z } from "zod";
import { ActionApproval } from "./action-approval.js";

type ToolResult = { output: unknown } | { errorText: string };
interface RunInput {
  text: string;
  model: ChatModel;
  effort?: string;
  shareTab: boolean;
  files: (UploadedFile & { name: string })[];
  windowId: number;
}

export class ChatRun {
  readonly chatId = crypto.randomUUID();
  private readonly browser = new BrowserScope();
  private readonly completed = new Map<
    string,
    { signature: string; result: ToolResult }
  >();
  private controller: AbortController | undefined;
  private runId: string | undefined;
  private controlMode: "local" | "explicit" = "explicit";
  private stopRequestedId: string | undefined;
  private stopping: Promise<void> | undefined;
  private continuation: WireMessage | undefined;
  private imageCount = 0;
  private imageBytes = 0;
  cancelled = false;
  readonly approval: ActionApproval;

  constructor(
    private readonly api: MonkeysApi,
    private readonly emit: (event: ChatEvent) => void,
    private readonly onCredits: (balance: number) => void,
  ) {
    this.approval = new ActionApproval(emit);
  }

  async send(input: RunInput): Promise<void> {
    if (this.controller) throw new Error("已有对话正在生成.");
    const controller = new AbortController();
    this.cancelled = false;
    this.controller = controller;
    const user: WireMessage = {
      id: crypto.randomUUID(),
      role: "user",
      parts: [
        ...(input.text ? [{ type: "text", text: input.text }] : []),
        ...input.files.map((file) => ({
          type: "file",
          url: file.url,
          mediaType: file.contentType,
          name: file.name,
        })),
      ],
    };
    try {
      this.browser.clear();
      if (input.shareTab && input.model.tools)
        await this.browser.shareCurrent(input.windowId);
      controller.signal.throwIfAborted();
      this.emit({
        type: "message",
        message: {
          id: user.id,
          role: "user",
          text: input.text,
          files: input.files.map((file) => file.name),
        },
      });
      this.emit({ type: "accepted" });
      await this.loop(input, user, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        try {
          await this.stop(false);
        } catch (stopError) {
          console.error("Failed chat run stop failed.", chatError(stopError));
        }
      }
      throw error;
    } finally {
      this.continuation = undefined;
      this.pruneImages();
      if (this.controller === controller) this.controller = undefined;
    }
  }

  async stop(userInitiated = true): Promise<void> {
    if (userInitiated) this.cancelled = true;
    const id = this.runId;
    this.controller?.abort();
    if (!id || this.controlMode === "local") return;
    if (!this.stopping) {
      this.stopping = this.confirmStop(id).finally(() => {
        this.stopping = undefined;
      });
    }
    await this.stopping;
  }

  get aborted(): boolean {
    return this.controller?.signal.aborted ?? false;
  }

  private async loop(
    input: RunInput,
    user: WireMessage,
    signal: AbortSignal,
  ): Promise<void> {
    for (let round = 0; round < 32; round += 1) {
      signal.throwIfAborted();
      this.runId = crypto.randomUUID();
      this.controlMode = "explicit";
      let payload = this.payload(input, round === 0 ? user : undefined);
      this.continuation = undefined;
      this.pruneImages();
      this.browser.beginModelStep();
      const request = this.api.request("/api/chat", {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json", Accept: "text/event-stream",
          "x-monkeys-mie-approval-description": "1",
        },
        body: payload,
      });
      payload = "";
      const response = await request;
      const stream = new StreamMessage(
        this.emit,
        (id, mode) => {
          this.runId = id;
          this.controlMode = mode;
        },
        this.onCredits,
      );
      for await (const event of readSse(response, signal)) stream.accept(event);
      if (!stream.finished) throw new Error("聊天连接意外中断, 回复尚未完成.");
      this.continuation = undefined;
      if (!stream.pending.length) return;
      this.imageCount = 0;
      this.imageBytes = 0;
      for (const tool of stream.pending) {
        signal.throwIfAborted();
        const result = await this.tool(tool, input, signal);
        signal.throwIfAborted();
        stream.completeTool(tool.toolCallId, result);
      }
      this.continuation = {
        ...stream.message,
        parts: stream.message.parts.filter(
          (part) => typeof part.toolCallId === "string",
        ),
      };
    }
    throw new Error("本轮浏览器操作已达到上限, 请继续发送消息.");
  }

  private payload(input: RunInput, user?: WireMessage): string {
    return JSON.stringify({
      id: this.chatId,
      runId: this.runId,
      mode: "solo",
      selectedChatModel: input.model.id,
      selectedVisibilityType: "private",
      agentEffortOverride: input.effort ?? null,
      browserContext: {
        version: 1,
        sessionId: this.browser.sessionId,
        tools: input.model.tools && input.shareTab ? [...BROWSER_TOOL_NAMES] : [],
      },
      ...(user ? { message: user } : { messages: [this.continuation] }),
    });
  }

  private pruneImages(): void {
    for (const [id, cached] of this.completed) {
      if (!("output" in cached.result)) continue;
      const output = cached.result.output as Record<string, unknown> | null;
      if (!output?.screenshot) continue;
      const { base64: _pixels, ...metadata } = output.screenshot as Record<
        string,
        unknown
      >;
      this.completed.set(id, {
        ...cached,
        result: { output: { screenshot: metadata } },
      });
    }
  }

  private async confirmStop(id: string): Promise<void> {
    const schema = z.object({
      state: z.enum(["running", "cancel_requested", "budget_stop", "done"]),
    });
    if (this.stopRequestedId !== id) {
      this.stopRequestedId = id;
      const ack = await this.api.json("/api/chat/stop", schema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: id, chatId: this.chatId }),
      });
      if (ack.state === "done") return;
    }
    const query = new URLSearchParams({ runId: id, chatId: this.chatId });
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const result = await this.api.json(`/api/chat/stop?${query}`, schema);
      if (result.state === "done") return;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(
      "本地操作已中止, 暂时无法确认 Monkeys 已停止. 请再次点击停止以查询状态.",
    );
  }

  private async tool(
    tool: PendingTool,
    input: RunInput,
    signal: AbortSignal,
  ): Promise<ToolResult> {
    if (!input.shareTab || !input.model.tools) {
      throw new Error("当前消息未启用浏览器工具.");
    }
    const signature = JSON.stringify([tool.name, tool.input]);
    const cached = this.completed.get(tool.toolCallId);
    if (cached) {
      if (cached.signature !== signature)
        throw new Error("工具调用标识被重复用于不同操作.");
      return cached.result;
    }
    if (this.completed.size >= 500)
      throw new Error("当前对话工具调用过多, 请开启新对话.");
    this.emit({
      type: "tool",
      id: tool.toolCallId,
      name: tool.name,
      status: "running",
    });
    let result: ToolResult;
    try {
      const output = await this.browser.execute(
        tool.name,
        tool.input,
        signal,
        input.model.vision,
        (name, args, signal, description) =>
          this.approval.request(name, args, signal, description),
      );
      const screenshot =
        tool.name === "mie_computer" &&
        (tool.input as { action?: unknown })?.action === "screenshot";
      if (screenshot) {
        const bytes =
          typeof output.base64 === "string"
            ? Math.ceil((output.base64.length * 3) / 4)
            : 0;
        if (
          !bytes ||
          this.imageCount >= 4 ||
          this.imageBytes + bytes > 3 * 1024 * 1024
        ) {
          throw new Error("截图超出限制, 请使用 JPEG 或降低 scale, 或使用页面文字.");
        }
        this.imageCount += 1;
        this.imageBytes += bytes;
      }
      result = { output: screenshot ? { screenshot: output } : output };
    } catch (error) {
      signal.throwIfAborted();
      const reason = chatError(error);
      console.error("Chat browser tool failed.", { name: tool.name, reason });
      result = { errorText: reason };
    }
    this.completed.set(tool.toolCallId, { signature, result });
    this.emit({
      type: "tool",
      id: tool.toolCallId,
      name: tool.name,
      status: "output" in result ? "done" : "error",
    });
    return result;
  }
}
