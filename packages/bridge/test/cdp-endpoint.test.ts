import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { resolveCdpEndpoint } from "../src/cdp-endpoint.js";

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "mie-cdp-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

async function register(name: string, pid: number) {
  const id = crypto.randomUUID();
  const cdpEndpointPath = path.join(root, `${id}-cdp.json`);
  await fs.writeFile(cdpEndpointPath, JSON.stringify({ port: 1, token: "t",
    httpEndpoint: `http://127.0.0.1:1/${name}`, wsEndpoint: `ws://127.0.0.1:1/${name}` }));
  await fs.writeFile(path.join(root, `${id}.json`), JSON.stringify({ version: 1,
    profile: { id, name, instanceId: crypto.randomUUID() },
    socketPath: path.join(root, `${id}.sock`), cdpEndpointPath, pid }));
}

it("resolves the endpoint of a live named profile", async () => {
  await register("default", process.pid);
  await register("profile3", process.pid);
  await expect(resolveCdpEndpoint("profile3", root)).resolves.toEqual({
    profile: "profile3", httpEndpoint: "http://127.0.0.1:1/profile3",
    wsEndpoint: "ws://127.0.0.1:1/profile3",
  });
});

it("rejects unknown, offline, and invalid profile names", async () => {
  await register("stale", 2 ** 22 + 12345);
  await expect(resolveCdpEndpoint("missing", root)).rejects.toThrow("not online");
  await expect(resolveCdpEndpoint("stale", root)).rejects.toThrow("not online");
  await expect(resolveCdpEndpoint("Bad Name", root))
    .rejects.toThrow("Invalid profile name: Bad Name");
});
