const MAX_EVENT_BYTES = 16 * 1024 * 1024;

export async function* readSse(
  response: Response,
  signal: AbortSignal,
): AsyncGenerator<unknown> {
  if (
    !response.headers.get("content-type")?.includes("text/event-stream") ||
    !response.body
  )
    throw new Error("Monkeys 未返回聊天数据流.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let data: string[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      if (pending.length > MAX_EVENT_BYTES) throw new Error("聊天数据流超出大小限制.");
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const line = pending.slice(0, newline).replace(/\r$/, "");
        pending = pending.slice(newline + 1);
        if (line === "") {
          const event = data.join("\n");
          data = [];
          size = 0;
          if (event === "[DONE]") return;
          if (event) {
            try {
              signal.throwIfAborted();
              yield JSON.parse(event);
            } catch (error) {
              if (error instanceof SyntaxError)
                throw new Error("聊天数据流包含无效事件.");
              throw error;
            }
          }
        } else if (line.startsWith("data:")) {
          const value = line.slice(5).replace(/^ /, "");
          size += value.length;
          if (size > MAX_EVENT_BYTES) throw new Error("聊天事件超出大小限制.");
          data.push(value);
        }
        newline = pending.indexOf("\n");
      }
      if (chunk.done) break;
    }
    if (pending.trim() || data.length) throw new Error("聊天数据流意外中断.");
  } finally {
    await reader.cancel().catch((error: unknown) => {
      console.warn("Chat stream cleanup failed.", {
        reason: error instanceof Error ? error.name : "Unknown stream error.",
      });
    });
    reader.releaseLock();
  }
}
