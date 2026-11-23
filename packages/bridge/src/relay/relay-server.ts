import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";

import type { CdpEventFrame } from "@mie/tool-defs/native-protocol";
import { z } from "zod";
import WebSocket, { WebSocketServer } from "ws";

import { BrowserModel, type CdpMessage } from "./browser-model.js";
import { CdpDispatcher } from "./cdp-dispatcher.js";
import { WorkerReplay } from "./worker-replay.js";
import {
  removeEndpointFile,
  writeEndpointFile,
  type CdpEndpointInfo,
} from "./endpoint-file.js";

export interface RelayBridge {
  onCdpEvent(listener: (event: CdpEventFrame) => void): () => void;
  onNativeDisconnect(listener: () => void): () => void;
  onNativeHeartbeat(listener: () => void): () => void;
  requestTool(
    tool: "tabs_context",
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  sendCdpCommand(
    command:
      | "chrome.debugger.attach"
      | "chrome.debugger.detach"
      | "chrome.debugger.sendCommand"
      | "chrome.tabs.create"
      | "chrome.tabs.remove",
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  sendRelayState(connected: boolean): boolean;
}

const DebuggerEventParamsSchema = z.object({
  replayed: z.boolean().optional(),
  source: z.object({
    tabId: z.number().int().positive(),
    sessionId: z.string().min(1).optional(),
  }),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).default({}),
});
const DebuggerDetachParamsSchema = z.object({
  source: z.object({ tabId: z.number().int().positive() }),
});
const TabCreatedParamsSchema = z.object({ tab: z.unknown() });
const TabRemovedParamsSchema = z.object({
  tabId: z.number().int().positive(),
});

export class RelayServer {
  private readonly httpServer: http.Server;
  private readonly webSocketServer = new WebSocketServer({ noServer: true });
  private readonly token = randomBytes(32).toString("hex");
  private readonly unsubscribe: Array<() => void>;
  private client: WebSocket | undefined;
  private dispatcher: CdpDispatcher | undefined;
  private model: BrowserModel | undefined;
  private workerReplay: WorkerReplay | undefined;
  private endpointInfo: CdpEndpointInfo | undefined;
  private browserVersion: Record<string, unknown> | undefined;
  private started = false;

  public constructor(
    private readonly bridge: RelayBridge,
    private readonly endpointPath: string,
    private readonly reportError: (error: unknown) => void,
  ) {
    this.httpServer = http.createServer((request, response) => {
      this.handleHttp(request, response);
    });
    this.httpServer.on("upgrade", (request, socket, head) => {
      this.handleUpgrade(request, socket, head);
    });
    this.httpServer.on("error", this.reportError);
    this.webSocketServer.on("error", this.reportError);
    this.unsubscribe = [
      bridge.onCdpEvent((event) => this.handleCdpEvent(event)),
      bridge.onNativeDisconnect(() => this.client?.terminate()),
      bridge.onNativeHeartbeat(() => {
        bridge.sendRelayState(Boolean(this.client));
      }),
    ];
  }

  public async start(): Promise<CdpEndpointInfo> {
    if (this.started) {
      throw new Error("CDP relay is already started.");
    }
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.httpServer.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.httpServer.off("error", onError);
        resolve();
      };
      this.httpServer.once("error", onError);
      this.httpServer.once("listening", onListening);
      this.httpServer.listen(0, "127.0.0.1");
    });
    const address = this.httpServer.address();
    if (!address || typeof address === "string") {
      throw new Error("CDP relay did not return a TCP address.");
    }
    const wsEndpoint = `ws://127.0.0.1:${address.port}/${this.token}`;
    this.endpointInfo = {
      port: address.port,
      token: this.token,
      httpEndpoint: `http://127.0.0.1:${address.port}/${this.token}`,
      wsEndpoint,
    };
    await writeEndpointFile(this.endpointPath, this.endpointInfo);
    this.started = true;
    return this.endpointInfo;
  }

  public async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.started = false;
    const client = this.client;
    this.client = undefined;
    this.model = undefined;
    this.dispatcher = undefined;
    this.workerReplay?.clear();
    this.workerReplay = undefined;
    this.bridge.sendRelayState(false);
    client?.terminate();
    for (const unsubscribe of this.unsubscribe) {
      unsubscribe();
    }
    const results = await Promise.allSettled([
      closeWebSocketServer(this.webSocketServer),
      closeHttpServer(this.httpServer),
      removeEndpointFile(this.endpointPath),
    ]);
    const errors = results.flatMap((result) => {
      return result.status === "rejected" ? [result.reason] : [];
    });
    if (errors.length > 0) {
      throw new AggregateError(errors, "CDP relay shutdown failed.");
    }
  }

  public endpoint(): CdpEndpointInfo | undefined {
    return this.endpointInfo;
  }

  private handleHttp(
    request: http.IncomingMessage,
    response: http.ServerResponse,
  ): void {
    const remainder = this.stripToken(request.url);
    const isVersionPath =
      remainder === "/json/version" || remainder === "/json/version/";
    if (request.method !== "GET" || !isVersionPath) {
      sendEmptyResponse(response, 404);
      return;
    }
    const body = JSON.stringify({
      Browser: browserProduct(this.browserVersion),
      "Protocol-Version": "1.3",
      webSocketDebuggerUrl: this.endpointInfo?.wsEndpoint,
    });
    response.writeHead(200, {
      "Content-Length": Buffer.byteLength(body),
      "Content-Type": "application/json",
    });
    response.end(body);
  }

  private handleUpgrade(
    request: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    if (this.stripToken(request.url) !== "") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (this.client) {
      rejectUpgrade(socket, 409, "Conflict");
      return;
    }
    this.webSocketServer.handleUpgrade(request, socket, head, (client) => {
      this.handleConnection(client);
    });
  }

  private handleConnection(client: WebSocket): void {
    this.client = client;
    const ready = this.initializeConnection(client);
    void ready.catch((error) => this.failConnection(client, error));
    client.on("message", (data) => {
      void ready
        .then(async () => await this.handleClientMessage(client, data.toString()))
        .catch((error) => this.failConnection(client, error));
    });
    client.on("close", () => this.closeConnection(client));
    client.on("error", (error) => this.failConnection(client, error));
  }

  private async initializeConnection(client: WebSocket): Promise<void> {
    if (!this.bridge.sendRelayState(true)) {
      throw new Error("Native messaging link is unavailable.");
    }
    const tabs = await this.bridge.requestTool("tabs_context", {});
    if (this.client !== client) {
      return;
    }
    const workerReplay = new WorkerReplay(
      (message) => this.sendToClient(client, message),
      (error) => this.failConnection(client, error),
    );
    this.workerReplay = workerReplay;
    const model = new BrowserModel(
      async (command, params) => {
        return await this.bridge.sendCdpCommand(command, params);
      },
      (message, replayed) => workerReplay.send(message, replayed),
      this.reportError,
      this.browserVersion,
      (version) => {
        this.browserVersion = version;
      },
    );
    model.initialize(tabs);
    this.model = model;
    this.dispatcher = new CdpDispatcher(model);
  }

  private async handleClientMessage(
    client: WebSocket,
    text: string,
  ): Promise<void> {
    if (this.client !== client || !this.dispatcher) {
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new Error("Invalid CDP JSON message.", { cause: error });
    }
    const replied = this.workerReplay?.begin(raw);
    try {
      const response = await this.dispatcher.dispatch(raw);
      this.sendToClient(client, response);
    } finally { replied?.(); }
  }

  private handleCdpEvent(event: CdpEventFrame): void {
    const model = this.model;
    if (!model) {
      return;
    }
    try {
      switch (event.event) {
        case "chrome.debugger.onEvent": {
          const value = DebuggerEventParamsSchema.parse(event.params);
          model.onDebuggerEvent(value.source, value.method, value.params, value.replayed);
          return;
        }
        case "chrome.debugger.onDetach": {
          const value = DebuggerDetachParamsSchema.parse(event.params);
          model.onDebuggerDetach(value.source.tabId);
          return;
        }
        case "chrome.tabs.onCreated": {
          const value = TabCreatedParamsSchema.parse(event.params);
          void model.onTabCreated(value.tab).catch(this.reportError);
          return;
        }
        case "chrome.tabs.onRemoved": {
          const value = TabRemovedParamsSchema.parse(event.params);
          model.onTabRemoved(value.tabId);
        }
      }
    } catch (error) {
      this.reportError(error);
    }
  }

  private sendToClient(client: WebSocket, message: CdpMessage): void {
    if (this.client !== client || client.readyState !== WebSocket.OPEN) {
      return;
    }
    try {
      client.send(JSON.stringify(message));
    } catch (error) {
      this.failConnection(client, error);
    }
  }

  private closeConnection(client: WebSocket): void {
    if (this.client !== client) {
      return;
    }
    this.client = undefined;
    this.model = undefined;
    this.dispatcher = undefined;
    this.workerReplay?.clear();
    this.workerReplay = undefined;
    this.bridge.sendRelayState(false);
  }

  private failConnection(client: WebSocket, error: unknown): void {
    this.reportError(error);
    if (client.readyState !== WebSocket.CLOSED) {
      client.terminate();
    }
  }

  // Returns the path after a constant-time token match, or undefined when
  // the first segment is not the token so every failure shares one branch.
  private stripToken(requestUrl: string | undefined): string | undefined {
    const pathname = parsePathname(requestUrl);
    if (pathname === undefined) {
      return undefined;
    }
    const segmentEnd = pathname.indexOf("/", 1);
    const segment =
      segmentEnd === -1 ? pathname.slice(1) : pathname.slice(1, segmentEnd);
    const expected = Buffer.from(this.token);
    const actual = Buffer.from(segment);
    if (actual.length !== expected.length) {
      return undefined;
    }
    if (!timingSafeEqual(actual, expected)) {
      return undefined;
    }
    return segmentEnd === -1 ? "" : pathname.slice(segmentEnd);
  }
}

function parsePathname(requestUrl: string | undefined): string | undefined {
  try {
    return new URL(requestUrl ?? "/", "http://127.0.0.1").pathname;
  } catch {
    return undefined;
  }
}

function browserProduct(version: Record<string, unknown> | undefined): string {
  return typeof version?.product === "string"
    ? version.product
    : "Chrome/mie-relay";
}

function sendEmptyResponse(response: http.ServerResponse, statusCode: number): void {
  response.writeHead(statusCode, { "Content-Length": "0" });
  response.end();
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  socket.end(
    `HTTP/1.1 ${status} ${reason}\r\nContent-Length: 0\r\n` +
      "Connection: close\r\n\r\n",
  );
}

async function closeHttpServer(server: http.Server): Promise<void> {
  if (!server.listening) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function closeWebSocketServer(server: WebSocketServer): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
