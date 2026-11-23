import { z } from "zod";
import { ObservedCdpTransport } from "./observed-cdp-transport.js";

const Message = z.object({ id: z.number().optional(),
  error: z.object({ message: z.string() }).optional(),
  result: z.record(z.string(), z.unknown()).optional() }).passthrough();
type Pending = { resolve(value: Record<string, unknown>): void;
  reject(error: Error): void };

export class FocusObserver {
  readonly trace: unknown[] = [];
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();

  private constructor(private readonly transport: ObservedCdpTransport) {
    transport.onmessage = (value) => {
      const message = Message.parse(value);
      this.trace.push({ direction: "receive", at: Date.now(), message });
      if (message.id === undefined) return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message));
      else waiter.resolve(message.result ?? {});
    };
    transport.onclose = () => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error("Diagnostic CDP transport closed."));
      }
      this.pending.clear();
    };
  }

  static async connect(endpoint: string) {
    return new FocusObserver(await ObservedCdpTransport.connect(endpoint));
  }

  async send(method: string, params: Record<string, unknown> = {}) {
    const id = ++this.nextId;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`Diagnostic CDP ${method} exceeded 25000ms.`));
        }, 25_000);
        this.trace.push({ direction: "send", at: Date.now(), id, method, params });
        this.transport.send({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async evaluate(expression: string) {
    const raw = await this.send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (raw.exceptionDetails) {
      throw new Error(`Diagnostic evaluation failed: ${JSON.stringify(raw)}`);
    }
    return z.object({ result: z.object({ value: z.unknown() }) }).parse(raw)
      .result.value;
  }

  async prepare() {
    await this.send("Target.createTarget", {
      url: "chrome-extension://lbgaeeehmhdbijkgjbeibnnbfonaafde/options.html",
    });
    return z.number().parse(await this.evaluate(`(async () => {
      const tab = await chrome.tabs.getCurrent();
      window.focusDiagnostic = { events: [] };
      chrome.tabs.onUpdated.addListener((id, change) => {
        window.focusDiagnostic.events.push({ at: Date.now(), kind: 'tab', id,
          change: { status: change.status, url: change.url, title: change.title } });
      });
      chrome.debugger.onEvent.addListener((source, method, params) => {
        window.focusDiagnostic.events.push({ at: Date.now(), kind: 'cdp', source,
          method, params });
      });
      return tab.id;
    })()`));
  }

  async tab(tabId: number) {
    return await this.evaluate(`(async () => {
      const tab = await chrome.tabs.get(${tabId});
      const targets = await chrome.debugger.getTargets();
      return { id: tab.id, url: tab.url ?? null, pendingUrl: tab.pendingUrl ?? null,
        title: tab.title ?? null, status: tab.status ?? null, active: tab.active,
        discarded: tab.discarded, debuggerTargets: targets.filter(t =>
          t.tabId === ${tabId}).map(t => ({ type: t.type, attached: t.attached,
            url: t.url, title: t.title })) };
    })()`);
  }

  close() { this.transport.close(); }
}
