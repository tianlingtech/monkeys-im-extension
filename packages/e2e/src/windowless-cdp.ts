import { z } from "zod";

const Reply = z.object({ id: z.number().optional(),
  error: z.object({ message: z.string() }).optional(),
  result: z.record(z.string(), z.unknown()).optional() }).passthrough();
type Waiter = { resolve(value: Record<string, unknown>): void;
  reject(error: Error): void };

export class WindowlessCdp {
  readonly trace: unknown[] = [];
  private id = 0;
  private readonly waiters = new Map<number, Waiter>();
  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", event => {
      const message = Reply.parse(JSON.parse(z.string().parse(event.data)));
      this.trace.push({ at: Date.now(), direction: "receive", message });
      if (message.id === undefined) return;
      const waiter = this.waiters.get(message.id);
      if (!waiter) return;
      this.waiters.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result ?? {});
    });
    socket.addEventListener("close", () => {
      for (const waiter of this.waiters.values()) {
        waiter.reject(new Error("Native diagnostic CDP closed."));
      }
      this.waiters.clear();
    });
  }

  static async connect(url: string) {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("CDP connect failed.")),
        { once: true });
    });
    return new WindowlessCdp(socket);
  }

  async send(method: string, params: Record<string, unknown> = {},
    sessionId?: string) {
    const id = ++this.id;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        this.waiters.set(id, { resolve, reject });
        timer = setTimeout(() => {
          this.waiters.delete(id);
          reject(new Error(`CDP diagnostic timeout: ${method}.`));
        }, 10_000);
        const request = { id, method, params, ...(sessionId ? { sessionId } : {}) };
        this.trace.push({ at: Date.now(), direction: "send", request });
        this.socket.send(JSON.stringify(request));
      });
    } finally { clearTimeout(timer); }
  }

  async worker(previousId?: string) {
    const deadline = Date.now() + 10_000;
    do {
      const result = z.object({ targetInfos: z.array(z.object({
        targetId: z.string(), type: z.string(), url: z.string(),
      })) }).parse(await this.send("Target.getTargets"));
      const target = result.targetInfos.find(item => item.type === "service_worker"
        && item.url.endsWith("lbgaeeehmhdbijkgjbeibnnbfonaafde/background.js")
        && item.targetId !== previousId);
      if (target) {
        const attached = await this.send("Target.attachToTarget", {
          targetId: target.targetId, flatten: true,
        });
        const sessionId = z.string().parse(attached.sessionId);
        await this.send("Runtime.enable", {}, sessionId);
        return { targetId: target.targetId, sessionId };
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    throw new Error("Extension worker unavailable.");
  }

  async evaluate(sessionId: string, expression: string) {
    const raw = await this.send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    }, sessionId);
    if (raw.exceptionDetails) throw new Error(JSON.stringify(raw.exceptionDetails));
    return z.object({ result: z.object({ value: z.unknown() }) }).parse(raw)
      .result.value;
  }

  close() { this.socket.close(); }
}
