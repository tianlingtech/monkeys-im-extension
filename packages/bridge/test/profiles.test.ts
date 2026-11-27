import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BridgeProtocolServer } from "../src/bridge-server.js";
import { ProfileRegistration } from "../src/profile-registration.js";
import { connectClient, FakeNativeTransport, type LineClient } from "./support.js";

let root: string;
const running: Array<{ server: BridgeProtocolServer; registration: ProfileRegistration }> = [];
const clients: LineClient[] = [];
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "mie-pr-")); });
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const { server, registration } of running.splice(0)) {
    await server.stop();
    await registration.stop();
  }
  await fs.rm(root, { recursive: true, force: true });
});

async function create(name: string, id = randomUUID()) {
  const socket = path.join(root, String(running.length), "bridge.sock");
  const registration = new ProfileRegistration({ id, name }, socket,
    path.join(path.dirname(socket), "cdp.json"), path.join(root, "registry"));
  const transport = new FakeNativeTransport();
  const server = new BridgeProtocolServer(transport, socket, undefined,
    registration.record.profile);
  running.push({ server, registration });
  await registration.start(() => server.start());
  const client = await connectClient(socket);
  clients.push(client);
  const hello = await client.read();
  expect(hello).toMatchObject({ profile: registration.record.profile });
  return { client, transport, registration, server };
}

it("routes equal tab/ref IDs to isolated transports and strips profile", async () => {
  const first = await create("default");
  const second = await create("profile1");
  for (const target of [first, second]) {
    target.client.write({ type: "tool_request", id: "same", tool: "read_page",
      args: { profile: target.registration.record.profile.name, tabId: 1 },
      expectedProfile: target.registration.record.profile });
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(first.transport.sent).toHaveLength(1);
  expect(second.transport.sent).toHaveLength(1);
  for (const [index, target] of [first, second].entries()) {
    const request = target.transport.sent[0] as { id: string; args: object };
    expect(request.args).not.toHaveProperty("profile");
    target.transport.reply({ type: "tool_response", id: request.id,
      payload: { account: index } });
    expect(await target.client.read()).toMatchObject({ payload: { account: index } });
  }
});

it("refuses wrong name, omitted default and stale instance before forwarding", async () => {
  const target = await create("profile1");
  for (const input of [
    { args: {} },
    { args: { profile: "profile2" } },
    { args: { profile: "profile1" }, expectedProfile: {
      ...target.registration.record.profile, instanceId: randomUUID(),
    } },
  ]) {
    target.client.write({ type: "tool_request", id: "wrong", tool: "tabs_context", ...input });
    expect(await target.client.read()).toMatchObject({
      error: { code: "PROFILE_IDENTITY_MISMATCH" },
    });
  }
  expect(target.transport.sent).toHaveLength(0);
});

it("rejects active name and UUID collisions without replacing original", async () => {
  const first = await create("profile1");
  await expect(create("profile1")).rejects.toMatchObject({ nameOnly: true });
  await expect(create("profile1", first.registration.record.profile.id))
    .rejects.toMatchObject({ nameOnly: false });
  await expect(create("other", first.registration.record.profile.id))
    .rejects.toMatchObject({ nameOnly: false });
  const record = JSON.parse(await fs.readFile(path.join(root, "registry",
    `${first.registration.record.profile.id}.json`), "utf8"));
  expect(record).toEqual(first.registration.record);
});

it("ignores dead records and removes only its own instance on stop", async () => {
  const first = await create("profile1");
  await first.server.stop();
  const second = await create("profile1", first.registration.record.profile.id);
  await first.registration.stop();
  const file = path.join(root, "registry", `${second.registration.record.profile.id}.json`);
  expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual(second.registration.record);
});
