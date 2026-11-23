import { once } from "node:events";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import type { CdpEventFrame } from "@mie/tool-defs/native-protocol";

import {
  RelayServer,
  type RelayBridge,
} from "../src/relay/relay-server.js";

describe("RelayServer", () => {
  let bridge: FakeRelayBridge;
  let endpointPath: string;
  let relay: RelayServer;
  let reportedErrors: unknown[];
  let tempDirectory: string;

  beforeEach(async () => {
    tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "mie-relay-"));
    endpointPath = path.join(tempDirectory, "cdp.json");
    bridge = new FakeRelayBridge();
    reportedErrors = [];
    relay = new RelayServer(
      bridge,
      endpointPath,
      (error) => reportedErrors.push(error),
    );
    await relay.start();
  });

  afterEach(async () => {
    await relay.stop();
    await fs.rm(tempDirectory, { recursive: true, force: true });
  });

  it("serves discovery, authenticates, and writes a secure endpoint file", async () => {
    const endpoint = relay.endpoint()!;
    const version = await fetch(`${endpoint.httpEndpoint}/json/version/`);
    const payload = (await version.json()) as Record<string, unknown>;
    const wrongToken = await fetch(
      `http://127.0.0.1:${endpoint.port}/wrong/json/version`,
    );
    const missingPath = await fetch(
      `http://127.0.0.1:${endpoint.port}/missing`,
    );
    const file = JSON.parse(await fs.readFile(endpointPath, "utf8"));
    const mode = (await fs.stat(endpointPath)).mode & 0o777;

    expect(version.status).toBe(200);
    expect(payload.webSocketDebuggerUrl).toBe(endpoint.wsEndpoint);
    expect(wrongToken.status).toBe(404);
    expect(missingPath.status).toBe(404);
    expect(await wrongToken.text()).toBe("");
    expect(await missingPath.text()).toBe("");
    expect(mode).toBe(0o600);
    expect(file).toEqual(endpoint);
    expect(new URL(endpoint.httpEndpoint).hostname).toBe("127.0.0.1");
  });

  it("orders cached worker delivery after actual websocket setup responses", async () => {
    const client = await TestWsClient.connect(relay.endpoint()!.wsEndpoint);
    const received: Array<Record<string, unknown>> = [];
    client.socket.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    client.send({ id: 1, method: "Target.setAutoAttach", params: { autoAttach: true } });
    await client.readUntil((m) => m.id === 1);
    let finish!: (value: Record<string, unknown>) => void;
    let started!: () => void;
    const waiting = new Promise<void>((resolve) => { started = resolve; });
    const original = bridge.sendCdpCommand.bind(bridge);
    vi.spyOn(bridge, "sendCdpCommand").mockImplementation(async (command, params) => {
      if (params.method === "Emulation.setEmulatedMedia") {
        started();
        return await new Promise((resolve) => { finish = resolve; });
      }
      if (params.method === "Target.setAutoAttach") {
        bridge.emitCdpEvent({ type: "cdp_event", event: "chrome.debugger.onEvent",
          params: { source: { tabId: 1 }, method: "Target.attachedToTarget",
            replayed: true, params: { sessionId: "worker", waitingForDebugger: false,
              targetInfo: { targetId: "worker-target", type: "worker", url: "" } } } });
      }
      return await original(command, params);
    });
    client.send({ id: 2, sessionId: "mie-tab-1", method: "Emulation.setEmulatedMedia" });
    await waiting;
    client.send({ id: 3, sessionId: "mie-tab-1", method: "Target.setAutoAttach",
      params: { autoAttach: true } });
    await client.readUntil((m) => m.id === 3);
    const isWorker = (m: Record<string, unknown>) =>
      (m.params as { sessionId?: string } | undefined)?.sessionId === "worker";
    expect(received.some(isWorker)).toBe(false);
    finish({});
    const attached = await client.readUntil(isWorker);
    expect(received.findIndex((m) => m.id === 2)).toBeLessThan(received.findIndex(isWorker));
    expect(JSON.stringify(attached)).not.toContain("replayed");
    await client.close();
  });

  it("performs the CDP handshake and rejects a second client", async () => {
    const endpoint = relay.endpoint()!;
    const client = await TestWsClient.connect(endpoint.wsEndpoint);
    client.send({ id: 1, method: "Browser.getVersion", params: {} });
    expect(await client.readUntil((message) => message.id === 1)).toMatchObject({
      id: 1,
      result: { protocolVersion: "1.3" },
    });
    client.send({
      id: 2,
      method: "Target.setAutoAttach",
      params: { autoAttach: true, flatten: true, waitForDebuggerOnStart: false },
    });
    const attached = await client.readUntil((message) => {
      return message.method === "Target.attachedToTarget";
    });
    expect(attached).toMatchObject({
      params: { sessionId: "mie-tab-1", targetInfo: { targetId: "target-1" } },
    });
    expect(await client.readUntil((message) => message.id === 2)).toMatchObject({
      id: 2,
      result: {},
    });
    const cachedVersion = await fetch(`${endpoint.httpEndpoint}/json/version`);
    await expect(cachedVersion.json()).resolves.toMatchObject({
      Browser: "Chrome/152.0.0.0",
    });
    await expectUpgradeStatus(endpoint.wsEndpoint, 409);

    await client.close();
    const nextClient = await TestWsClient.connect(endpoint.wsEndpoint);
    nextClient.send({
      id: 3,
      method: "Browser.getVersion",
      params: {},
    });
    expect(await nextClient.readUntil((message) => message.id === 3)).toMatchObject({
      result: { product: "Chrome/152.0.0.0", userAgent: "Chrome/152" },
    });
    nextClient.send({
      id: 4,
      method: "Target.setAutoAttach",
      params: { autoAttach: true, flatten: true, waitForDebuggerOnStart: false },
    });
    expect(
      await nextClient.readUntil((message) => {
        return message.method === "Target.attachedToTarget";
      }),
    ).toMatchObject({ params: { sessionId: "mie-tab-1" } });
    await nextClient.readUntil((message) => message.id === 4);
    await nextClient.close();
    await waitFor(() => bridge.relayStates.length === 4);
    expect(bridge.relayStates).toEqual([true, false, true, false]);
  });

  it("rejects near-miss tokens of the same length and token prefixes", async () => {
    const endpoint = relay.endpoint()!;
    const flipped =
      endpoint.token.slice(0, -1) + (endpoint.token.endsWith("0") ? "1" : "0");
    const nearMiss = await fetch(
      `http://127.0.0.1:${endpoint.port}/${flipped}/json/version`,
    );
    const suffixed = await fetch(
      `http://127.0.0.1:${endpoint.port}/${endpoint.token}x/json/version`,
    );
    const bare = await fetch(`http://127.0.0.1:${endpoint.port}/${endpoint.token}`);

    expect([nearMiss.status, suffixed.status, bare.status]).toEqual([404, 404, 404]);
    expect(await nearMiss.text()).toBe("");
    expect(await suffixed.text()).toBe("");
  });

  it("returns indistinguishable 404 bytes for bad websocket paths", async () => {
    const endpoint = relay.endpoint()!;
    const badToken = `ws://127.0.0.1:${endpoint.port}/wrong`;
    const missing = `ws://127.0.0.1:${endpoint.port}/missing/path`;

    const badResponse = await rejectedUpgrade(badToken);
    const missingResponse = await rejectedUpgrade(missing);
    expect(badResponse).toEqual({ status: 404, body: "" });
    expect(missingResponse).toEqual(badResponse);
  });

  it("closes the websocket on native disconnect", async () => {
    const client = await TestWsClient.connect(relay.endpoint()!.wsEndpoint);
    const closed = once(client.socket, "close");

    bridge.emitNativeDisconnect();

    await closed;
    expect(client.socket.readyState).toBe(WebSocket.CLOSED);
  });

  it("keeps the connection when one newly managed tab cannot attach", async () => {
    const client = await TestWsClient.connect(relay.endpoint()!.wsEndpoint);
    client.send({
      id: 1,
      method: "Target.setAutoAttach",
      params: { autoAttach: true, flatten: true, waitForDebuggerOnStart: false },
    });
    await client.readUntil((message) => message.id === 1);
    bridge.failAttachTabIds.add(99);
    bridge.emitCdpEvent({
      type: "cdp_event",
      event: "chrome.tabs.onCreated",
      params: { tab: { id: 99, url: "chrome://settings", active: false } },
    });
    await waitFor(() => reportedErrors.length === 1);

    expect(client.socket.readyState).toBe(WebSocket.OPEN);
    client.send({ id: 2, method: "Browser.getVersion", params: {} });
    await expect(
      client.readUntil((message) => message.id === 2),
    ).resolves.toMatchObject({ id: 2, result: { product: "Chrome/152.0.0.0" } });
    await client.close();
  });

  it("returns 404 for malformed HTTP and upgrade targets without exiting", async () => {
    const port = relay.endpoint()!.port;
    const malformedHttp = await rawHttp(
      port,
      "GET http://[::1 HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
    );
    const malformedUpgrade = await rawHttp(
      port,
      [
        "GET http://[::1 HTTP/1.1",
        "Host: localhost",
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "",
        "",
      ].join("\r\n"),
    );

    expect(malformedHttp).toMatch(/^HTTP\/1\.1 404/);
    expect(malformedUpgrade).toMatch(/^HTTP\/1\.1 404/);
    const healthy = await fetch(`${relay.endpoint()!.httpEndpoint}/json/version`);
    expect(healthy.status).toBe(200);
  });

  it("removes the discovery file on stop", async () => {
    await relay.stop();
    await expect(fs.access(endpointPath)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

class FakeRelayBridge implements RelayBridge {
  public readonly failAttachTabIds = new Set<number>();
  public readonly relayStates: boolean[] = [];
  private readonly cdpListeners = new Set<(event: CdpEventFrame) => void>();
  private readonly disconnectListeners = new Set<() => void>();
  private readonly heartbeatListeners = new Set<() => void>();
  private nextTabId = 2;

  public onCdpEvent(listener: (event: CdpEventFrame) => void): () => void {
    this.cdpListeners.add(listener);
    return () => this.cdpListeners.delete(listener);
  }

  public onNativeDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  public onNativeHeartbeat(listener: () => void): () => void {
    this.heartbeatListeners.add(listener);
    return () => this.heartbeatListeners.delete(listener);
  }

  public async requestTool(): Promise<Record<string, unknown>> {
    return {
      tabs: [{ tabId: 1, url: "about:blank", title: "One", active: false }],
    };
  }

  public async sendCdpCommand(
    command: Parameters<RelayBridge["sendCdpCommand"]>[0],
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const target = params.target as { tabId?: number } | undefined;
    if (
      command === "chrome.debugger.attach" &&
      target?.tabId !== undefined &&
      this.failAttachTabIds.has(target.tabId)
    ) {
      throw new Error("Another debugger is already attached");
    }
    if (command === "chrome.tabs.create") {
      return {
        id: this.nextTabId++,
        index: 0,
        windowId: 1,
        active: false,
        pinned: false,
        url: "about:blank",
      };
    }
    if (
      command === "chrome.debugger.sendCommand" &&
      params.method === "Target.getTargetInfo"
    ) {
      const commandTarget = params.target as { tabId: number };
      return {
        targetInfo: {
          targetId: `target-${commandTarget.tabId}`,
          type: "page",
          title: "",
          url: "about:blank",
        },
      };
    }
    if (
      command === "chrome.debugger.sendCommand" &&
      params.method === "Browser.getVersion"
    ) {
      return {
        product: "Chrome/152.0.0.0",
        userAgent: "Chrome/152",
      };
    }
    return {};
  }

  public sendRelayState(connected: boolean): boolean {
    this.relayStates.push(connected);
    return true;
  }

  public emitNativeDisconnect(): void {
    for (const listener of this.disconnectListeners) {
      listener();
    }
  }

  public emitCdpEvent(event: CdpEventFrame): void {
    for (const listener of this.cdpListeners) {
      listener(event);
    }
  }
}

class TestWsClient {
  private readonly messages: Array<Record<string, unknown>> = [];
  private readonly waiters: Array<(message: Record<string, unknown>) => void> = [];

  private constructor(public readonly socket: WebSocket) {
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString()) as Record<string, unknown>;
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter(message);
      } else {
        this.messages.push(message);
      }
    });
  }

  public static async connect(url: string): Promise<TestWsClient> {
    const socket = new WebSocket(url);
    await once(socket, "open");
    return new TestWsClient(socket);
  }

  public send(message: Record<string, unknown>): void {
    this.socket.send(JSON.stringify(message));
  }

  public async readUntil(
    predicate: (message: Record<string, unknown>) => boolean,
  ): Promise<Record<string, unknown>> {
    while (true) {
      const index = this.messages.findIndex(predicate);
      if (index >= 0) {
        return this.messages.splice(index, 1)[0]!;
      }
      const message = await new Promise<Record<string, unknown>>((resolve) => {
        this.waiters.push(resolve);
      });
      if (predicate(message)) {
        return message;
      }
      this.messages.push(message);
    }
  }

  public async close(): Promise<void> {
    const closed = once(this.socket, "close");
    this.socket.close();
    await closed;
  }
}

async function expectUpgradeStatus(url: string, status: number): Promise<void> {
  const response = await rejectedUpgrade(url);
  expect(response.status).toBe(status);
}

async function rejectedUpgrade(
  url: string,
): Promise<{ body: string; status: number }> {
  const socket = new WebSocket(url);
  return await new Promise((resolve, reject) => {
    socket.once("unexpected-response", (_request, response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    socket.once("open", () => reject(new Error("WebSocket unexpectedly opened.")));
    socket.once("error", () => undefined);
  });
}

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Condition was not met before timeout.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

async function rawHttp(port: number, request: string): Promise<string> {
  const socket = net.createConnection({ host: "127.0.0.1", port });
  const chunks: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => chunks.push(chunk));
  const closed = once(socket, "close");
  await once(socket, "connect");
  socket.write(request);
  await closed;
  return Buffer.concat(chunks).toString("utf8");
}
