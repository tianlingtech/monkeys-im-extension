import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { BridgeProtocolServer } from "../src/bridge-server.js";
import { connectClient, FakeNativeTransport, type LineClient } from "./support.js";

let directory: string;
let file: string;
let transport: FakeNativeTransport;
let server: BridgeProtocolServer;
let client: LineClient;

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "mie-file-input-test-"));
  file = path.join(directory, "sample 文件.txt");
  await fs.writeFile(file, "fixture");
  transport = new FakeNativeTransport();
  server = new BridgeProtocolServer(transport, path.join(directory, "bridge.sock"));
  await server.start();
  client = await connectClient(path.join(directory, "bridge.sock"));
  await client.read();
});

afterEach(async () => {
  vi.restoreAllMocks();
  client.close();
  await server.stop();
  await fs.rm(directory, { recursive: true, force: true });
});

function send(files: string[], timeout = 1000) {
  client.write({ id: "files", type: "tool_request", tool: "set_input_files",
    args: { tabId: 1, backendNodeId: 2, files }, timeout_ms: timeout });
}

it("rejects missing files and directories before native send", async () => {
  for (const input of [path.join(directory, "missing"), directory]) {
    send([input], 100);
    expect(await client.read()).toMatchObject({ id: "files", error: { code: "TOOL_ERROR" } });
    expect(transport.sent).toHaveLength(0);
  }
});

it("adds verified metadata and preserves file order and duplicates", async () => {
  client.write({ id: "files", type: "tool_request", tool: "set_input_files",
    args: { tabId: 1, backendNodeId: 2, frameId: "child", files: [file, file] } });
  await vi.waitFor(() => expect(transport.sent).toHaveLength(1));
  expect(transport.sent[0]).toMatchObject({ args: {
    frameId: "child", files: [file, file], verifiedFiles: [
      { name: "sample 文件.txt", size: 7 }, { name: "sample 文件.txt", size: 7 },
    ],
  } });
});

it("validates the internal requestTool entrypoint as well", async () => {
  await expect(server.requestTool("set_input_files", {
    tabId: 1, backendNodeId: 2, files: [directory],
  }, 100)).rejects.toThrow(/regular file/i);
  expect(transport.sent).toHaveLength(0);
  const pending = server.requestTool("set_input_files", {
    tabId: 1, backendNodeId: 2, frameId: "child", files: [],
  });
  await vi.waitFor(() => expect(transport.sent).toHaveLength(1));
  const frame = transport.sent[0] as { id: string };
  expect(frame).toMatchObject({ args: {
    frameId: "child", files: [], verifiedFiles: [],
  } });
  transport.reply({ id: frame.id, type: "tool_response", payload: { content: "ok" } });
  await expect(pending).resolves.toEqual({ content: "ok" });
});

it("rejects unreadable files before sending", async () => {
  vi.spyOn(fs, "access").mockRejectedValueOnce(new Error("Controlled read denial."));
  send([file]);
  expect(await client.read()).toMatchObject({ error: { code: "TOOL_ERROR" } });
  expect(transport.sent).toHaveLength(0);
});

it("does not send after preparation times out", async () => {
  const stat = await fs.stat(file);
  let finish!: (value: typeof stat) => void;
  vi.spyOn(fs, "stat").mockImplementationOnce(async () =>
    await new Promise((resolve) => { finish = resolve; }));
  send([file], 30);
  expect(await client.read()).toMatchObject({ error: { code: "TIMEOUT" } });
  finish(stat);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(transport.sent).toHaveLength(0);
});

it("does not send an old prepared request after native reconnect", async () => {
  const stat = await fs.stat(file);
  let finish!: (value: typeof stat) => void;
  vi.spyOn(fs, "stat").mockImplementationOnce(async () =>
    await new Promise((resolve) => { finish = resolve; }));
  send([file]);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  transport.disconnect();
  transport.available = true;
  finish(stat);
  expect(await client.read()).toMatchObject({ error: { code: "NOT_SENT" } });
  expect(transport.sent).toHaveLength(0);
});

it("does not send when the client closes during preparation", async () => {
  const stat = await fs.stat(file);
  let finish!: (value: typeof stat) => void;
  vi.spyOn(fs, "stat").mockImplementationOnce(async () =>
    await new Promise((resolve) => { finish = resolve; }));
  send([file]);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  client.close();
  await new Promise((resolve) => setTimeout(resolve, 20));
  finish(stat);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(transport.sent).toHaveLength(0);
});

it("invalidates internal file preparation when the bridge stops", async () => {
  const stat = await fs.stat(file);
  let finish!: (value: typeof stat) => void;
  vi.spyOn(fs, "stat").mockImplementationOnce(async () =>
    await new Promise((resolve) => { finish = resolve; }));
  const pending = server.requestTool("set_input_files", {
    tabId: 1, backendNodeId: 2, files: [file],
  });
  const rejected = expect(pending).rejects.toMatchObject({ code: "NOT_SENT" });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await server.stop();
  finish(stat);
  await rejected;
  expect(transport.sent).toHaveLength(0);
});
