import { z } from "zod";
import type { ChatEvent } from "./protocol.js";
import { BrowserToolNameSchema, type BrowserToolName } from "./browser-tools.js";
import { safeChatDiagnostic } from "./privacy.js";

export interface WireMessage {
  id: string;
  role: "user" | "assistant";
  parts: Record<string, unknown>[];
}
export interface PendingTool {
  toolCallId: string;
  name: BrowserToolName;
  input: unknown;
}
const BaseSchema = z.object({ type: z.string().max(128) }).passthrough();
const TextSchema = z.object({
  id: z.string().max(256),
  delta: z.string().max(1_000_000),
});
const ToolSchema = z.object({
  toolCallId: z.string().min(1).max(256),
  toolName: z.string().min(1).max(128),
  input: z.unknown(),
  providerExecuted: z.boolean().optional(),
});

export class StreamMessage {
  message: WireMessage = { id: crypto.randomUUID(), role: "assistant", parts: [] };
  pending: PendingTool[] = [];
  finished = false;
  finishReason: string | undefined;
  private publishedId: string | undefined;
  private readonly serverTools = new Map<string, {
    name: string; state: "running" | "input-error" | "done";
  }>();

  constructor(
    private readonly emit: (event: ChatEvent) => void,
    private readonly runControl: (id: string, mode: "local" | "explicit") => void,
    private readonly credits: (amount: number) => void,
  ) {}

  accept(raw: unknown): void {
    const event = BaseSchema.parse(raw);
    if (this.finished && !event.type.startsWith("data-")) {
      throw new Error("Received content after chat completion.");
    }
    switch (event.type) {
      case "start": {
        const start = z
          .object({ messageId: z.string().min(1).max(256).optional() })
          .parse(raw);
        this.message = { ...this.message, id: start.messageId ?? this.message.id };
        this.publish();
        return;
      }
      case "text-start": {
        const { id } = z.object({ id: z.string().max(256) }).parse(raw);
        this.addPart({ type: "text", text: "", id });
        return;
      }
      case "text-delta":
        this.text(TextSchema.parse(raw));
        return;
      case "tool-input-available":
        this.tool(ToolSchema.parse(raw));
        return;
      case "tool-output-available":
      case "tool-output-error":
        this.serverResult(raw, event.type === "tool-output-error");
        return;
      case "error":
        throw new Error(
          z.object({ errorText: z.string().max(2000) }).parse(raw).errorText,
        );
      case "abort":
        throw new Error("Monkeys 已中止此次生成.");
      case "finish": {
        const finish = z
          .object({ finishReason: z.string().max(128).optional() })
          .parse(raw);
        if ([...this.serverTools.values()].some((tool) => tool.state === "running"))
          throw new Error("Server tool result is missing; chat is incomplete.");
        this.finished = true;
        this.finishReason = finish.finishReason;
        if (finish.finishReason === "error") throw new Error("Monkeys 生成失败.");
        return;
      }
      case "data-run-control": {
        const control = z
          .object({
            data: z.object({
              runId: z.string().uuid(),
              mode: z.enum(["explicit", "local"]),
            }),
          })
          .parse(raw);
        this.runControl(control.data.runId, control.data.mode);
        return;
      }
      case "data-credits-charge": {
        const charge = z
          .object({
            data: z.object({
              newTotalBalance: z.number().finite(),
            }),
          })
          .parse(raw);
        this.credits(charge.data.newTotalBalance);
        return;
      }
      case "data-model-failure":
        throw new Error("模型生成失败, 请查看已收到的回复后重试.");
      case "data-agent-run-status": {
        const status = z
          .object({
            data: z.object({ status: z.string(), exitReason: z.string().optional() }),
          })
          .parse(raw);
        if (status.data.exitReason === "user-canceled") {
          throw new Error("本次生成已取消.");
        }
        if (status.data.status === "failed") throw new Error("Monkeys 执行失败.");
        return;
      }
      case "tool-input-error": {
        const failed = ToolSchema.extend({ errorText: z.string().max(2000) })
          .parse(raw);
        if (failed.toolName.startsWith("mie_"))
          throw new Error("Monkeys 生成了无效的工具参数.");
        this.tool(failed);
        this.serverResult(failed, true, true);
        return;
      }
      default:
        if (
          event.type.startsWith("data-") ||
          [
            "start-step",
            "finish-step",
            "text-end",
            "reasoning-start",
            "reasoning-delta",
            "reasoning-end",
            "tool-input-start",
            "tool-input-delta",
            "source-url",
            "source-document",
            "file",
          ].includes(event.type)
        )
          return;
        throw new Error(`不支持的聊天事件: ${event.type}`);
    }
  }

  completeTool(id: string, result: { output: unknown } | { errorText: string }): void {
    this.message = {
      ...this.message,
      parts: this.message.parts.map((part) =>
        part.toolCallId === id
          ? {
              ...part,
              ...result,
              state: "output" in result ? "output-available" : "output-error",
            }
          : part,
      ),
    };
  }

  private text(event: z.infer<typeof TextSchema>): void {
    const part = this.message.parts.find(
      (part) => part.type === "text" && part.id === event.id,
    );
    if (!part) throw new Error("Chat text delta has no matching start.");
    const text = String(part.text) + event.delta;
    if (text.length > 2_000_000) throw new Error("回复超出大小限制.");
    this.message = {
      ...this.message,
      parts: this.message.parts.map((item) =>
        item === part ? { ...item, text } : item,
      ),
    };
    this.publish();
  }

  private tool(event: z.infer<typeof ToolSchema>): void {
    if (this.pending.some((tool) => tool.toolCallId === event.toolCallId)
      || this.serverTools.has(event.toolCallId)) {
      throw new Error("Duplicate tool call.");
    }
    const local = BrowserToolNameSchema.safeParse(event.toolName);
    if (!local.success) {
      if (event.toolName.startsWith("mie_"))
        throw new Error("Unknown browser tool.");
      if (this.serverTools.size >= 500)
        throw new Error("Too many server tool calls in this reply.");
      this.serverTools.set(event.toolCallId, {
        name: event.toolName, state: "running",
      });
      return;
    }
    if (event.providerExecuted)
      throw new Error("Browser tool cannot execute on the server.");
    this.pending = [
      ...this.pending,
      { toolCallId: event.toolCallId, name: local.data, input: event.input },
    ];
    this.addPart({
      type: `tool-${event.toolName}`,
      toolCallId: event.toolCallId,
      state: "input-available",
      input: event.input,
    });
  }

  private serverResult(raw: unknown, failed: boolean, inputError = false): void {
    const event = z.object({ toolCallId: z.string().min(1).max(256) }).parse(raw);
    if (this.pending.some((tool) => tool.toolCallId === event.toolCallId))
      throw new Error("Browser tool cannot execute on the server.");
    const tool = this.serverTools.get(event.toolCallId);
    if (!tool) throw new Error("Server tool result has no matching call.");
    if (tool.state === "done") throw new Error("Duplicate server tool result.");
    if (tool.state === "input-error" && !failed)
      throw new Error("Server tool with invalid input cannot return output.");
    if (failed) {
      const failure = z.object({ errorText: z.string().max(2000) }).parse(raw);
      console.warn("Monkeys server tool failed.", {
        name: safeChatDiagnostic(tool.name),
        reason: safeChatDiagnostic(failure.errorText),
      });
    } else {
      z.object({ output: z.unknown() }).parse(raw);
    }
    this.serverTools.set(event.toolCallId, {
      ...tool, state: inputError ? "input-error" : "done",
    });
  }

  private addPart(part: Record<string, unknown>): void {
    this.message = { ...this.message, parts: [...this.message.parts, part] };
  }

  private publish(): void {
    const replacesId =
      this.publishedId !== undefined && this.publishedId !== this.message.id
        ? this.publishedId
        : undefined;
    this.publishedId = this.message.id;
    this.emit({
      type: "message",
      ...(replacesId ? { replacesId } : {}),
      message: {
        id: this.message.id,
        role: "assistant",
        files: [],
        text: this.message.parts
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join(""),
      },
    });
  }
}
