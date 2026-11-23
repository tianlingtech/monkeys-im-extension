import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProtocolServer } from "../src/bridge-server.js";
import { connectClient, FakeNativeTransport, type LineClient } from "./support.js";

let directory: string;
let transport: FakeNativeTransport;
let server: BridgeProtocolServer;
let client: LineClient;
let args: Record<string, unknown>;
const dummy = "dummy-password-canary";

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), "mie-secret-"));
  args = { tabId: 1, backendNodeId: 2, filePath: path.join(directory, "dummy.key"),
    expectedOrigin: "https://example.test", expectedPathname: "/password" };
  await fs.writeFile(String(args.filePath), dummy, { mode: 0o600 });
  const grant = path.join(directory, "grant.json");
  const { tabId: _tab, backendNodeId: _node, ...binding } = args;
  await fs.writeFile(grant, JSON.stringify({ version: 1, grants: [binding] }),
    { mode: 0o600 });
  transport = new FakeNativeTransport();
  server = new BridgeProtocolServer(transport, path.join(directory, "bridge.sock"), grant);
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

function send(input = args, timeout = 1000) {
  client.write({ id: "secret", type: "tool_request", tool: "set_password_from_file",
    args: input, timeout_ms: timeout });
}

async function frame() {
  await vi.waitFor(() => expect(transport.sent).toHaveLength(1));
  return transport.sent[0] as { id: string; args: Record<string, unknown> };
}

it("prepares the private native frame and exposes only a safe result", async () => {
  send();
  const request = await frame();
  expect(request.args.secret).toBe(dummy);
  expect(request.args.filePath).toBeUndefined();
  transport.reply({ id: request.id, type: "tool_response",
    payload: { ok: true, backendNodeId: 2 }, extra: dummy });
  expect(await client.read()).toEqual({ id: "secret", type: "tool_response",
    payload: { ok: true, backendNodeId: 2 } });
});

it.each([
  { payload: { ok: true, backendNodeId: 2, value: dummy } },
  { error: { code: "SECRET_TARGET_MISMATCH", message: dummy } },
  { error: { code: dummy, message: dummy } },
  { type: dummy, payload: { value: dummy } },
])("rejects or sanitizes unexpected native output %j", async (response) => {
  send();
  const request = await frame();
  transport.reply({ id: request.id, type: "tool_response", ...response });
  const output = await client.read();
  expect(output).toMatchObject({ error: { code: expect.stringMatching(/^SECRET_/) } });
  expect(JSON.stringify(output)).not.toContain(dummy);
});

it("rejects caller-supplied secrets without forwarding or echoing field names", async () => {
  send({ ...args, secret: dummy, [dummy]: true });
  const response = await client.read();
  expect(response).toMatchObject({ error: { code: "INVALID_SECRET_SOURCE" } });
  expect(JSON.stringify(response)).not.toContain(dummy);
  expect(transport.sent).toHaveLength(0);
});

it("sanitizes send exceptions and does not retry after disconnect", async () => {
  vi.spyOn(transport, "send").mockImplementationOnce(() => { throw new Error(dummy); });
  send();
  const response = await client.read();
  expect(response).toMatchObject({ error: { code: "NOT_SENT" } });
  expect(JSON.stringify(response)).not.toContain(dummy);
  send();
  await frame();
  transport.disconnect();
  expect(await client.read()).toMatchObject({ error: { code: "SENT_LINK_LOST" } });
  transport.available = true;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(transport.sent).toHaveLength(1);
});

it("validates and sanitizes the internal tool entrypoint", async () => {
  await expect(server.requestTool("set_password_from_file", { ...args, secret: dummy }))
    .rejects.toMatchObject({ code: "INVALID_SECRET_SOURCE" });
  const pending = server.requestTool("set_password_from_file", args);
  const request = await frame();
  transport.reply({ id: request.id, type: "tool_response",
    error: { code: "SECRET_INPUT_FAILED", message: dummy } });
  await expect(pending).rejects.toThrow(
    "Password input failed; its outcome may be unknown.",
  );
});

it.each(["timeout", "reconnect", "client-close"])(
  "does not forward late preparation after %s", async (condition) => {
    const realpath = fs.realpath.bind(fs);
    let resume!: () => void;
    vi.spyOn(fs, "realpath").mockImplementationOnce(async (file) => {
      await new Promise<void>((resolve) => { resume = resolve; });
      return realpath(file);
    });
    send(args, condition === "timeout" ? 30 : 1000);
    await vi.waitFor(() => expect(resume).toBeTypeOf("function"));
    if (condition === "timeout") {
      expect(await client.read()).toMatchObject({ error: { code: "TIMEOUT" } });
    } else if (condition === "reconnect") {
      transport.disconnect();
      transport.available = true;
    } else {
      client.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    resume();
    if (condition === "reconnect") {
      expect(await client.read()).toMatchObject({ error: { code: "NOT_SENT" } });
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(transport.sent).toHaveLength(0);
  },
);
