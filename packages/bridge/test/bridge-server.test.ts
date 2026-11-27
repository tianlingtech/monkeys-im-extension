import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import packageInfo from "../package.json";

import {
  BridgeProtocolServer,
  MAX_CLIENT_FRAME_BYTES,
} from "../src/bridge-server.js";
import {
  MAX_CLIENT_WRITE_BUFFER_BYTES,
  writeFrameToSocket,
} from "../src/client-io.js";
import { acquireSocketLock } from "../src/socket.js";
import { connectClient, FakeNativeTransport, type LineClient } from "./support.js";

interface Fixture {
  client: LineClient;
  server: BridgeProtocolServer;
  socketPath: string;
  tempDirectory: string;
  transport: FakeNativeTransport;
}

describe("bridge protocol server", () => {
  let fixture: Fixture;

  beforeEach(async () => {
    const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "mie-bridge-test-"));
    const socketPath = path.join(tempDirectory, "mie-bridge", "42", "bridge.sock");
    const transport = new FakeNativeTransport();
    const server = new BridgeProtocolServer(transport, socketPath);
    await server.start();
    const client = await connectClient(socketPath);
    fixture = { client, server, socketPath, tempDirectory, transport };
  });

  afterEach(async () => {
    fixture.client.close();
    await fixture.server.stop();
    await fs.rm(fixture.tempDirectory, { recursive: true, force: true });
  });

  it("sends hello first and creates secure socket permissions", async () => {
    const hello = await fixture.client.read();
    const directoryStat = await fs.stat(path.dirname(fixture.socketPath));
    const directoryMode = directoryStat.mode & 0o777;
    const socketMode = (await fs.stat(fixture.socketPath)).mode & 0o777;

    expect(hello).toMatchObject({
      type: "hello",
      protocol_version: 1,
      bridge_version: packageInfo.version,
      tool_defs_version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    });
    expect(directoryMode).toBe(0o700);
    expect(socketMode).toBe(0o600);
  });

  it("removes a socket left by a dead process before listening", async () => {
    fixture.client.close();
    await fixture.server.stop();
    await fs.mkdir(path.dirname(fixture.socketPath), { recursive: true });
    const child = spawn(
      process.execPath,
      [
        "-e",
        [
          "const net = require('node:net');",
          "const server = net.createServer();",
          "server.listen(process.argv[1], () => process.stdout.write('ready\\n'));",
          "setInterval(() => {}, 1000);",
        ].join(""),
        fixture.socketPath,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    await once(child.stdout, "data");
    child.kill("SIGKILL");
    await once(child, "exit");
    expect((await fs.lstat(fixture.socketPath)).isSocket()).toBe(true);

    fixture.server = new BridgeProtocolServer(
      fixture.transport,
      fixture.socketPath,
    );
    await fixture.server.start();
    fixture.client = await connectClient(fixture.socketPath);

    expect(await fixture.client.read()).toMatchObject({ type: "hello" });
  });

  it("routes a valid response and preserves the client id", async () => {
    await fixture.client.read();
    fixture.client.write({
      id: "1",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    await waitFor(() => fixture.transport.sent.length === 1);
    const forwarded = fixture.transport.sent[0] as { id: string };

    fixture.transport.reply({
      id: forwarded.id,
      type: "tool_response",
      payload: { tabs: [] },
    });

    expect(await fixture.client.read()).toEqual({
      id: "1",
      type: "tool_response",
      payload: { tabs: [] },
    });
  });

  it("delivers a 500 KiB response completely to a reading client", async () => {
    await fixture.client.read();
    fixture.client.write({
      id: "large",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    await waitFor(() => fixture.transport.sent.length === 1);
    const forwarded = fixture.transport.sent[0] as { id: string };
    const data = "x".repeat(500 * 1024);

    fixture.transport.reply({
      id: forwarded.id,
      type: "tool_response",
      payload: { data },
    });
    const response = (await fixture.client.read()) as {
      payload: { data: string };
    };

    expect(response.payload.data).toHaveLength(data.length);
    expect(fixture.client.socket.destroyed).toBe(false);
  });

  it("preserves diagnostic metadata in native screenshot errors", async () => {
    await fixture.client.read();
    fixture.client.write({ id: "diagnostic", type: "tool_request", tool: "computer",
      args: { action: "screenshot", tabId: 3 } });
    await waitFor(() => fixture.transport.sent.length === 1);
    const forwarded = fixture.transport.sent[0] as { id: string };
    const error = { code: "TOOL_ERROR", message: "Capture failed.", data: {
      diagnosticId: "d8649b1e-c6f5-4e35-a93e-9e9012dac309",
      diagnosticStatus: "pending",
    } };
    fixture.transport.reply({ id: forwarded.id, type: "tool_response", error });
    expect(await fixture.client.read()).toEqual({ id: "diagnostic",
      type: "tool_response", error });
  });

  it("reports invalid frames with ids without closing the connection", async () => {
    await fixture.client.read();
    fixture.client.writeRaw("{bad-json");
    fixture.client.write({ id: "bad", type: "tool_request" });

    expect(await fixture.client.read()).toMatchObject({
      id: "bad",
      error: { code: "TOOL_ERROR" },
    });

    fixture.client.write({
      id: "good",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
      timeout_ms: 10,
    });
    expect(await fixture.client.read()).toMatchObject({
      id: "good",
      error: { code: "TIMEOUT" },
    });
  });

  it("processes a valid frame before an oversized frame in one batch", async () => {
    await fixture.client.read();
    const valid = JSON.stringify({
      id: "valid",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    const oversized = JSON.stringify({
      id: "oversized",
      padding: "x".repeat(MAX_CLIENT_FRAME_BYTES),
    });
    fixture.client.socket.write(`${valid}\n${oversized}\n`);

    expect(await fixture.client.read()).toMatchObject({
      id: "oversized",
      error: { code: "TOOL_ERROR" },
    });
    await waitFor(() => fixture.transport.sent.length === 1);
    const forwarded = fixture.transport.sent[0] as { id: string };
    fixture.transport.reply({
      id: forwarded.id,
      type: "tool_response",
      payload: { ok: true },
    });
    expect(await fixture.client.read()).toMatchObject({
      id: "valid",
      payload: { ok: true },
    });
  });

  it("destroys an oversized unfinished frame without an id", async () => {
    await fixture.client.read();
    const closePromise = once(fixture.client.socket, "close");
    const nestedId = '{"args":{"id":"nested"},"padding":"';
    fixture.client.socket.write(
      nestedId + "x".repeat(MAX_CLIENT_FRAME_BYTES),
    );

    await closePromise;
    expect(fixture.client.socket.destroyed).toBe(true);
  });

  it("drops a response that arrives after timeout", async () => {
    await fixture.client.read();
    fixture.client.write({
      id: "slow",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
      timeout_ms: 10,
    });
    await waitFor(() => fixture.transport.sent.length === 1);
    const forwarded = fixture.transport.sent[0] as { id: string };

    expect(await fixture.client.read()).toMatchObject({
      id: "slow",
      error: { code: "TIMEOUT" },
    });
    fixture.transport.reply({
      id: forwarded.id,
      type: "tool_response",
      payload: { late: true },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fixture.client.queuedFrames).toBe(0);
  });

  it("distinguishes requests not sent from links lost after send", async () => {
    await fixture.client.read();
    fixture.transport.available = false;
    fixture.client.write({
      id: "offline",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    expect(await fixture.client.read()).toMatchObject({
      id: "offline",
      error: { code: "NOT_SENT" },
    });

    fixture.transport.available = true;
    fixture.client.write({
      id: "in-flight",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    await waitFor(() => fixture.transport.sent.length === 1);
    fixture.transport.disconnect();
    const response = await fixture.client.read();

    expect(response).toMatchObject({
      id: "in-flight",
      error: { code: "SENT_LINK_LOST" },
    });
    expect(JSON.stringify(response)).toContain("screenshot");
  });

  it("keeps identical request ids isolated across clients", async () => {
    await fixture.client.read();
    const secondClient = await connectClient(fixture.socketPath);
    await secondClient.read();
    fixture.client.write({
      id: "1",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    secondClient.write({
      id: "1",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
    });
    await waitFor(() => fixture.transport.sent.length === 2);
    const first = fixture.transport.sent[0] as { id: string };
    const second = fixture.transport.sent[1] as { id: string };

    fixture.transport.reply({
      id: second.id,
      type: "tool_response",
      payload: { owner: "second" },
    });
    fixture.transport.reply({
      id: first.id,
      type: "tool_response",
      payload: { owner: "first" },
    });

    expect(await fixture.client.read()).toMatchObject({ payload: { owner: "first" } });
    expect(await secondClient.read()).toMatchObject({ payload: { owner: "second" } });
    secondClient.close();
  });

  it("settles a malformed extension response immediately", async () => {
    await fixture.client.read();
    fixture.client.write({
      id: "drift",
      type: "tool_request",
      tool: "tabs_context",
      args: {},
      timeout_ms: 1_000,
    });
    await waitFor(() => fixture.transport.sent.length === 1);
    const forwarded = fixture.transport.sent[0] as { id: string };

    fixture.transport.reply({
      id: forwarded.id,
      type: "tool_response",
      result: { tabs: [] },
    });
    const response = await fixture.client.read();

    expect(response).toMatchObject({
      id: "drift",
      error: { code: "TOOL_ERROR" },
    });
    expect(JSON.stringify(response)).toContain("payload");
  });

  it("exposes CDP commands, events, tools, and disconnects to relay", async () => {
    await fixture.client.read();
    const events: unknown[] = [];
    const heartbeats: boolean[] = [];
    const unsubscribeEvent = fixture.server.onCdpEvent((event) => {
      events.push(event);
    });
    const unsubscribeHeartbeat = fixture.server.onNativeHeartbeat(() => {
      heartbeats.push(true);
    });
    const command = fixture.server.sendCdpCommand(
      "chrome.debugger.sendCommand",
      { target: { tabId: 7 }, method: "Runtime.evaluate", params: {} },
    );
    await waitFor(() => fixture.transport.sent.length === 1);
    const cdpFrame = fixture.transport.sent[0] as { id: string };
    fixture.transport.reply({
      id: cdpFrame.id,
      type: "cdp_result",
      payload: { result: { value: 2 } },
    });
    await expect(command).resolves.toEqual({ result: { value: 2 } });

    const tool = fixture.server.requestTool("tabs_context", {});
    await waitFor(() => fixture.transport.sent.length === 2);
    const toolFrame = fixture.transport.sent[1] as { id: string };
    fixture.transport.reply({
      id: toolFrame.id,
      type: "tool_response",
      payload: { tabs: [] },
    });
    await expect(tool).resolves.toEqual({ tabs: [] });
    fixture.transport.reply({
      type: "cdp_event",
      event: "chrome.tabs.onCreated",
      params: { tab: { id: 7 } },
    });
    fixture.transport.reply({ type: "heartbeat" });

    expect(events).toHaveLength(1);
    expect(heartbeats).toHaveLength(1);
    unsubscribeEvent();
    unsubscribeHeartbeat();
  });

  it("rejects pending relay commands on native disconnect", async () => {
    await fixture.client.read();
    const command = fixture.server.sendCdpCommand(
      "chrome.debugger.sendCommand",
      { target: { tabId: 7 }, method: "Runtime.evaluate", params: {} },
    );
    const rejection = expect(command).rejects.toThrow(
      "Native messaging link disconnected.",
    );
    await waitFor(() => fixture.transport.sent.length === 1);
    fixture.transport.disconnect();
    await rejection;
  });

  it("serializes concurrent socket ownership", async () => {
    fixture.client.close();
    await fixture.server.stop();
    const first = new BridgeProtocolServer(
      new FakeNativeTransport(),
      fixture.socketPath,
    );
    const second = new BridgeProtocolServer(
      new FakeNativeTransport(),
      fixture.socketPath,
    );
    const results = await Promise.allSettled([first.start(), second.start()]);
    const winnerIndex = results.findIndex(({ status }) => status === "fulfilled");
    const loserIndex = results.findIndex(({ status }) => status === "rejected");

    expect(winnerIndex).toBeGreaterThanOrEqual(0);
    expect(loserIndex).toBeGreaterThanOrEqual(0);
    const winner = winnerIndex === 0 ? first : second;
    const loser = loserIndex === 0 ? first : second;
    await loser.stop();
    fixture.server = winner;
    fixture.client = await connectClient(fixture.socketPath);
    expect(await fixture.client.read()).toMatchObject({ type: "hello" });
  });

  it("removes a stale lockfile before claiming the socket", async () => {
    fixture.client.close();
    await fixture.server.stop();
    const lockPath = path.join(path.dirname(fixture.socketPath), "bridge.lock");
    await fs.writeFile(lockPath, "2147483647\n", "utf8");
    fixture.server = new BridgeProtocolServer(
      fixture.transport,
      fixture.socketPath,
    );
    await fixture.server.start();
    fixture.client = await connectClient(fixture.socketPath);

    await expect(fs.access(lockPath)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fixture.client.read()).toMatchObject({ type: "hello" });
  });

  it("serializes concurrent stale lock cleanup", async () => {
    fixture.client.close();
    await fixture.server.stop();
    const lockPath = path.join(path.dirname(fixture.socketPath), "bridge.lock");
    await fs.writeFile(lockPath, "2147483647\n", "utf8");
    const first = new BridgeProtocolServer(
      new FakeNativeTransport(),
      fixture.socketPath,
    );
    const second = new BridgeProtocolServer(
      new FakeNativeTransport(),
      fixture.socketPath,
    );
    const results = await Promise.allSettled([first.start(), second.start()]);
    const winnerIndex = results.findIndex(({ status }) => status === "fulfilled");
    const loserIndex = results.findIndex(({ status }) => status === "rejected");

    expect(winnerIndex).toBeGreaterThanOrEqual(0);
    expect(loserIndex).toBeGreaterThanOrEqual(0);
    const winner = winnerIndex === 0 ? first : second;
    const loser = loserIndex === 0 ? first : second;
    await loser.stop();
    fixture.server = winner;
    fixture.client = await connectClient(fixture.socketPath);
    expect(await fixture.client.read()).toMatchObject({ type: "hello" });
  });

  it("retries a busy lock while stopping the owner", async () => {
    await fixture.client.read();
    const lock = await acquireSocketLock(fixture.socketPath);
    const stopping = fixture.server.stop();
    const releasing = new Promise<void>((resolve, reject) => {
      setTimeout(() => {
        lock.release().then(resolve, reject);
      }, 50);
    });

    await Promise.all([stopping, releasing]);
    await expect(fs.access(fixture.socketPath)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

describe("client output backpressure", () => {
  it("keeps write-false clients until the buffer crosses the limit", () => {
    const highWaterMark = fakeSocket(false, 64 * 1024);
    const blocked = fakeSocket(true, MAX_CLIENT_WRITE_BUFFER_BYTES + 1);
    const healthy = fakeSocket(true, 0);

    expect(writeFrameToSocket(highWaterMark.socket, { large: true })).toBe(true);
    expect(writeFrameToSocket(blocked.socket, { ok: false })).toBe(false);
    expect(writeFrameToSocket(healthy.socket, { ok: true })).toBe(true);
    expect(highWaterMark.destroyed()).toBe(false);
    expect(blocked.destroyed()).toBe(true);
    expect(healthy.destroyed()).toBe(false);
  });
});

async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 1_000;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error("Condition was not met before timeout.");
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

function fakeSocket(accepted: boolean, writableLength: number) {
  let destroyed = false;
  const socket = {
    get destroyed() {
      return destroyed;
    },
    writableLength,
    destroy: () => {
      destroyed = true;
      return socket;
    },
    write: () => accepted,
  } as unknown as import("node:net").Socket;
  return { socket, destroyed: () => destroyed };
}
