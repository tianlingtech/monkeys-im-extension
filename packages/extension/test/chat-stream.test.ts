import { describe, expect, it, vi } from "vitest";
vi.mock("../src/tools/index.js", () => ({ TOOL_HANDLERS: new Map() }));
vi.mock("../src/tools/tabs.js", () => ({ isManagedTab: () => false }));
vi.mock("../src/tools/tab-activity.js", () => ({ withToolActivity: vi.fn() }));
vi.mock("../src/debugger.js", () => ({ debuggerManager: { send: vi.fn() } }));
import { readSse } from "../src/chat/sse.js";
import { StreamMessage } from "../src/chat/stream-message.js";

function response(chunks: Uint8Array[]) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

describe("chat event streaming", () => {
  it("accepts repeated pinned starts across merged SDK streams", () => {
    const emit = vi.fn();
    const stream = new StreamMessage(emit, vi.fn(), vi.fn());
    stream.accept({ type: "start", messageId: "assistant-1" });
    stream.accept({
      type: "data-run-control",
      data: {
        runId: "b451bd5d-b216-4107-82ed-a1ad0523c691",
        mode: "explicit",
      },
    });
    stream.accept({ type: "start", messageId: "assistant-1" });
    stream.accept({ type: "text-start", id: "text" });
    stream.accept({ type: "text-delta", id: "text", delta: "实际回复" });
    stream.accept({ type: "start" });
    stream.accept({ type: "text-end", id: "text" });
    stream.accept({ type: "finish", finishReason: "stop" });
    expect(stream.message).toMatchObject({
      id: "assistant-1",
      parts: [{ type: "text", text: "实际回复" }],
    });
    expect(
      emit.mock.calls
        .filter(([event]) => event.type === "message")
        .every(([event]) => event.message.id === "assistant-1" && !event.replacesId),
    ).toBe(true);
  });

  it("updates the authoritative message id without losing received tool parts", () => {
    const emit = vi.fn();
    const stream = new StreamMessage(emit, vi.fn(), vi.fn());
    stream.accept({ type: "start", messageId: "provisional-id" });
    stream.accept({ type: "text-start", id: "text" });
    stream.accept({ type: "text-delta", id: "text", delta: "已有内容" });
    stream.accept({
      type: "tool-input-available",
      toolCallId: "call-1",
      toolName: "mie_read_page",
      input: { tabId: 7 },
    });
    stream.accept({ type: "start", messageId: "server-authoritative-id" });
    expect(emit).toHaveBeenLastCalledWith({
      type: "message",
      replacesId: "provisional-id",
      message: {
        id: "server-authoritative-id",
        role: "assistant",
        text: "已有内容",
        files: [],
      },
    });
    stream.completeTool("call-1", { output: { content: "正文" } });
    expect(stream.message).toMatchObject({
      id: "server-authoritative-id",
      parts: [
        { type: "text", text: "已有内容" },
        {
          toolCallId: "call-1",
          state: "output-available",
          output: { content: "正文" },
        },
      ],
    });
  });

  it("decodes split UTF-8, CRLF and heartbeat comments", async () => {
    const bytes = new TextEncoder().encode(
      ': heartbeat\r\n\r\ndata: {"type":"text-delta",' +
        '"id":"t","delta":"中文"}\r\n\r\ndata: [DONE]\r\n\r\n',
    );
    const chunks = Array.from(bytes, (byte) => new Uint8Array([byte]));
    const events = [];
    for await (const event of readSse(response(chunks), new AbortController().signal)) {
      events.push(event);
    }
    expect(events).toEqual([{ type: "text-delta", id: "t", delta: "中文" }]);
  });

  it("reports malformed and truncated stream events", async () => {
    for (const text of ["data: invalid\n\n", 'data: {"type":"finish"}']) {
      await expect(async () => {
        for await (const _event of readSse(
          response([new TextEncoder().encode(text)]),
          new AbortController().signal,
        )) {
          void _event;
        }
      }).rejects.toThrow();
    }
  });

  it("accepts authoritative billing events after the SDK finish event", () => {
    const emit = vi.fn();
    const charge = vi.fn();
    const stream = new StreamMessage(emit, vi.fn(), charge);
    stream.accept({ type: "start", messageId: "assistant-1" });
    stream.accept({ type: "text-start", id: "text" });
    stream.accept({ type: "text-delta", id: "text", delta: "完成" });
    stream.accept({ type: "finish", finishReason: "stop" });
    stream.accept({ type: "data-credits-charge", data: { newTotalBalance: 123 } });
    expect(stream.finished).toBe(true);
    expect(charge).toHaveBeenCalledWith(123);
    expect(emit).toHaveBeenLastCalledWith({
      type: "message",
      message: {
        id: "assistant-1",
        role: "assistant",
        text: "完成",
        files: [],
      },
    });
    expect(() =>
      stream.accept({ type: "text-delta", id: "text", delta: "bad" }),
    ).toThrow("after chat completion");
  });

  it("keeps the real message and tool identity for continuation", () => {
    const stream = new StreamMessage(vi.fn(), vi.fn(), vi.fn());
    stream.accept({ type: "start", messageId: "server-message-id" });
    stream.accept({
      type: "tool-input-available",
      toolCallId: "call-1",
      toolName: "mie_read_page",
      input: { tabId: 7 },
    });
    stream.completeTool("call-1", { output: { content: "页面" } });
    expect(stream.message).toMatchObject({
      id: "server-message-id",
      parts: [
        {
          type: "tool-mie_read_page",
          toolCallId: "call-1",
          input: { tabId: 7 },
          state: "output-available",
          output: { content: "页面" },
        },
      ],
    });
    expect(() =>
      stream.accept({
        type: "tool-input-available",
        toolCallId: "call-1",
        toolName: "mie_read_page",
        input: { tabId: 7 },
      }),
    ).toThrow("Duplicate");
  });

  it("fails closed on unregistered tools and model failure terminals", () => {
    const stream = new StreamMessage(vi.fn(), vi.fn(), vi.fn());
    expect(() =>
      stream.accept({
        type: "tool-input-available",
        toolCallId: "bad",
        toolName: "mie_javascript_exec",
        input: { code: "document.cookie" },
      }),
    ).toThrow();
    expect(() => stream.accept({ type: "data-model-failure", data: {} })).toThrow(
      "失败",
    );
  });
});
