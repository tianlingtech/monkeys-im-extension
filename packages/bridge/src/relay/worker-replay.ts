import { z } from "zod";

import type { CdpMessage } from "./browser-model.js";

const SESSION_LIMIT = 128;
const MESSAGE_LIMIT = 20_000;
const CommandSchema = z.object({
  method: z.string(), sessionId: z.string().min(1).max(1024),
});
interface PendingSession {
  count: number;
  workers: Map<string, CdpMessage>;
}

export class WorkerReplay {
  private readonly pending = new Map<string, PendingSession>();
  private readonly parents = new Map<string, string | undefined>();

  public constructor(
    private readonly deliver: (message: CdpMessage) => void,
    private readonly fail: (error: Error) => void,
  ) {}

  public begin(raw: unknown): () => void {
    const parsed = CommandSchema.safeParse(raw);
    if (!parsed.success || !isInitialization(parsed.data.method)) {
      return () => undefined;
    }
    const id = parsed.data.sessionId;
    const state = this.pending.get(id) ?? { count: 0, workers: new Map() };
    this.pending.set(id, state);
    state.count += 1;
    return () => {
      if (this.pending.get(id) !== state) return;
      state.count -= 1;
      if (state.count > 0) return;
      this.pending.delete(id);
      for (const message of state.workers.values()) this.deliver(message);
    };
  }

  public send(message: CdpMessage, replayed = false): void {
    const child = message.params?.sessionId;
    if (message.method === "Target.detachedFromTarget" && typeof child === "string") {
      this.remove(child);
    }
    if (message.method !== "Target.attachedToTarget" || typeof child !== "string") {
      this.deliver(message);
      return;
    }
    this.parents.set(child, message.sessionId);
    const state = message.sessionId ? this.pending.get(message.sessionId) : undefined;
    const type = (message.params?.targetInfo as { type?: string } | undefined)?.type;
    if (!replayed || type !== "worker" || !state?.count) {
      this.deliver(message);
      return;
    }
    if ((!state.workers.has(child) && state.workers.size >= SESSION_LIMIT) ||
      JSON.stringify(message).length > MESSAGE_LIMIT) {
      this.clear();
      this.fail(new Error("Worker replay buffer limit exceeded."));
      return;
    }
    state.workers.set(child, message);
  }

  public clear(): void {
    this.pending.clear();
    this.parents.clear();
  }

  private remove(sessionId: string): void {
    const pending = [sessionId];
    const removed = new Set<string>();
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (removed.has(id)) continue;
      removed.add(id);
      for (const [child, parent] of this.parents) {
        if (parent === id) pending.push(child);
      }
      this.parents.delete(id);
      this.pending.delete(id);
      for (const state of this.pending.values()) state.workers.delete(id);
    }
  }
}

function isInitialization(method: string): boolean {
  return INITIALIZATION_COMMANDS.has(method) || method.startsWith("Emulation.");
}

const INITIALIZATION_COMMANDS = new Set([
  "Page.enable", "Page.getFrameTree", "Page.setLifecycleEventsEnabled",
  "Page.addScriptToEvaluateOnNewDocument", "Page.createIsolatedWorld",
  "Runtime.enable", "Runtime.disable", "Runtime.runIfWaitingForDebugger",
  "Network.enable", "Log.enable", "Target.setAutoAttach",
]);
