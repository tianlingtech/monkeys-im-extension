import {
  CHAT_PORT,
  ChatEventSchema,
  type ChatCommand,
  type ChatEvent,
} from "./protocol.js";
import type { ResourceRequest } from "./monkeys/adapters/resources.js";

export class PanelTransport {
  private readonly port = chrome.runtime.connect({ name: CHAT_PORT });
  private readonly listeners = new Set<(event: ChatEvent) => void>();
  private readonly requests = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (reason: Error) => void;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();
  private connected = true;
  private readonly keepalive: ReturnType<typeof setInterval>;

  constructor() {
    this.port.onMessage.addListener((raw: unknown) => {
      const parsed = ChatEventSchema.safeParse(raw);
      if (!parsed.success) {
        this.emit({ type: "notice", text: "收到无效的聊天响应, 请重新打开侧栏." });
        return;
      }
      const event = parsed.data;
      if (event.type === "resource_result") {
        const pending = this.requests.get(event.requestId);
        if (!pending) return;
        clearTimeout(pending.timeout);
        this.requests.delete(event.requestId);
        if (event.error) pending.reject(new Error(event.error));
        else pending.resolve(event.data);
      } else this.emit(event);
    });
    this.port.onDisconnect.addListener(() => {
      this.connected = false;
      clearInterval(this.keepalive);
      for (const pending of this.requests.values()) {
        clearTimeout(pending.timeout);
        pending.reject(new Error("聊天连接已断开."));
      }
      this.requests.clear();
      this.emit({ type: "connection_closed" });
      this.emit({ type: "notice", text: "连接已断开, 请重新打开侧栏." });
    });
    this.keepalive = setInterval(() => this.send({ type: "ping" }), 20_000);
  }

  subscribe(listener: (event: ChatEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async initialize(): Promise<void> {
    const window = await chrome.windows.getCurrent();
    if (window.id === undefined) throw new Error("无法确定当前浏览器窗口.");
    this.send({ type: "initialize", windowId: window.id });
  }

  send = (command: ChatCommand): void => {
    if (!this.connected) {
      this.emit({ type: "notice", text: "连接已断开, 请重新打开侧栏." });
      return;
    }
    this.port.postMessage(command);
  };

  request: ResourceRequest = async (resource, method = "GET", body) => {
    if (!this.connected) throw new Error("聊天连接已断开.");
    const requestId = crypto.randomUUID();
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.requests.delete(requestId);
        reject(new Error("数据读取超时, 请重试."));
      }, 35_000);
      this.requests.set(requestId, { resolve, reject, timeout });
      this.send({ type: "resource", requestId, resource, method, body });
    });
  };

  dispose(): void {
    clearInterval(this.keepalive);
    this.port.disconnect();
  }
  private emit(event: ChatEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
