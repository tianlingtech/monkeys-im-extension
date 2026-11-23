import assert from "node:assert/strict";
import net from "node:net";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, readEnvironmentState }
  from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { exampleClient } from "../dist/example-needs-client.js";
import { SocketHelloFrameSchema } from "../../tool-defs/dist/socket-protocol.js";
import { ProfileIdentitySchema } from "../../tool-defs/dist/profiles.js";

async function helloAt(socketPath) {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let buffer = "", finished = false;
    const done = (error, value) => {
      if (finished) return;
      finished = true; socket.destroy(); error ? reject(error) : resolve(value);
    };
    socket.setEncoding("utf8"); socket.setTimeout(3000);
    socket.once("timeout", () => done(new Error("Hello timeout.")));
    socket.once("error", error => done(error));
    socket.once("end", () => done(new Error("Socket ended before hello.")));
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 16384) return done(new Error("Hello too large."));
      const end = buffer.indexOf("\n"); if (end < 0) return;
      try { done(null, SocketHelloFrameSchema.parse(JSON.parse(buffer.slice(0, end)))); }
      catch (error) { done(error); }
    });
  });
}

const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const [background, manifest] = z.tuple([Hash, Hash]).parse(process.argv.slice(2));
assert.equal(await readEnvironmentState(), undefined);
const build = { ...await exampleBuildIdentity(), manifestSha256: createHash("sha256")
  .update(await readFile("packages/extension/dist/manifest.json")).digest("hex") };
assert.equal(build.hashes.find(row => row.file.endsWith("background.js")).sha256, background);
assert.equal(build.manifestSha256, manifest);
const directory = ".e2e-test/runs/agent-activity-handoff-" +
  new Date().toISOString().replace(/[:.]/g, "-");
await mkdir(directory, { recursive: true });
let state, client;
try {
  state = await startEnvironment(); client = await exampleClient(state.socketPath);
  const baseline = await client.request("tabs_context", {});
  assert.deepEqual(baseline.tabs, []);
  const hello = await helloAt(state.socketPath);
  const profile = ProfileIdentitySchema.parse(hello.profile);
  const config = { MIE_BRIDGE_SOCKET: state.socketPath, TMPDIR: `${state.tempRoot}/tmp`,
    MIE_PROFILE_REGISTRY_DIR: `${process.cwd()}/${directory}/registry` };
  for (const [name, value] of Object.entries({ owned: state, config, build, baseline, hello })) {
    await writeFile(`${directory}/${name}.json`, JSON.stringify(value, null, 2));
  }
  process.stdout.write(JSON.stringify({ directory, pid: state.pid,
    tempRoot: state.tempRoot, profile }) + "\n");
} catch (error) {
  if (state) await cleanEnvironment(state);
  throw error;
} finally { client?.close(); }
