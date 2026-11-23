import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readFile, writeFile, chmod, lstat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, readEnvironmentState }
  from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { exampleClient } from "../dist/example-needs-client.js";
import { ProfileLifecycleHarness, readOwnedHello } from "./profile-lifecycle-helpers.mjs";
import { wrapperSource } from "./profile-lifecycle-wrapper-source.mjs";

const Hash = z.string().regex(/^[a-f0-9]{64}$/);
const [background, manifest] = z.tuple([Hash, Hash]).parse(process.argv.slice(2));
assert.equal(await readEnvironmentState(), undefined);
const build = { ...await exampleBuildIdentity(), manifestSha256: createHash("sha256")
  .update(await readFile("packages/extension/dist/manifest.json")).digest("hex") };
assert.equal(build.hashes.find(row => row.file.endsWith("background.js")).sha256, background);
assert.equal(build.manifestSha256, manifest);
const directory = resolve(".e2e-test/runs/profile-lifecycle-handoff-" +
  new Date().toISOString().replace(/[:.]/g, "-"));
await mkdir(directory, { recursive: true });
let state, client, h;
try {
  state = await startEnvironment(); client = await exampleClient(state.socketPath);
  h = new ProfileLifecycleHarness(state, client, directory);
  const baseline = { managed: await client.request("tabs_context", {}),
    browser: await h.inventory("handoff-initial-tabs-owned") };
  assert.deepEqual(baseline.managed.tabs, []);
  assert.equal(baseline.browser.version, "0.8.0");
  await h.detach();
  const hello = await readOwnedHello(state.socketPath);
  assert.ok(hello.profile);
  const registryDirectory = join(state.tempRoot, "home/.config/mie/profiles");
  const registry = JSON.parse(await readFile(join(registryDirectory,
    `${hello.profile.id}.json`), "utf8"));
  assert.equal(registry.profile.instanceId, hello.profile.instanceId);
  const extension = resolve("packages/extension/dist");
  const runtime = { ownerToken: state.ownerToken, tempRoot: state.tempRoot,
    chromePath: state.chromePath, profileDirectory: state.profileDirectory,
    registryDirectory,
    fixedFlags: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
      "--no-first-run", "--no-default-browser-check", "--disable-sync",
      "--disable-background-networking",
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable",
      "--use-mock-keychain", "--allow-file-access-from-files",
      "--silent-debugger-extension-api", "--remote-debugging-port=0",
      "--enable-logging", `--log-file=${join(state.tempRoot, "chrome-launch.log")}`,
      "--window-size=1280,800"],
    ownerStateFile: fileURLToPath(new URL("../.state/environment.json", import.meta.url)),
    launchPidFile: join(state.tempRoot, "launch-pid.json"),
    argvLog: join(state.tempRoot, "launch-argv.jsonl") };
  const wrapperPath = join(state.tempRoot, "launch-cft.mjs");
  const source = wrapperSource(process.execPath, import.meta.resolve("zod"));
  await writeFile(join(state.tempRoot, "launch-runtime.json"), JSON.stringify(runtime, null, 2),
    { mode: 0o600 });
  await writeFile(wrapperPath, source, { mode: 0o700 }); await chmod(wrapperPath, 0o700);
  await promisify(execFile)(process.execPath, ["--check", wrapperPath]);
  const target = { profileId: hello.profile.id, executable: state.chromePath,
    userDataDir: state.profileDirectory, profileDirectory: "Default" };
  const direct = { version: 1, profiles: { [hello.profile.name]: target } };
  const cold = { version: 1, profiles: { [hello.profile.name]: {
    ...target, executable: wrapperPath } } };
  for (const [name, value] of Object.entries({ "launch-direct": direct, "launch-wrapper": cold })) {
    await writeFile(join(directory, `${name}.json`), JSON.stringify(value, null, 2), { mode: 0o600 });
  }
  const config = { HOME: join(state.tempRoot, "home"), TMPDIR: join(state.tempRoot, "tmp"),
    MIE_BRIDGE_SOCKET: state.socketPath, MIE_PROFILE_REGISTRY_DIR: registryDirectory,
    MIE_PROFILE_LAUNCH_CONFIG: join(directory, "launch-direct.json") };
  const wrapper = { path: wrapperPath, sha256: createHash("sha256").update(source).digest("hex"),
    mode: ((await lstat(wrapperPath)).mode & 0o777).toString(8), runtime,
    requiredArgv: [`--user-data-dir=${state.profileDirectory}`, "--profile-directory=Default",
      "about:blank"], sourceCopy: join(directory, "launch-cft-source.mjs"),
    controlScript: fileURLToPath(new URL("./profile-lifecycle-owner-control.mjs", import.meta.url)) };
  await writeFile(wrapper.sourceCopy, source);
  for (const [name, value] of Object.entries({ owned: state, "current-owned": state,
    config, build, baseline, hello, wrapper })) {
    await writeFile(join(directory, `${name}.json`), JSON.stringify(value, null, 2));
  }
  process.stdout.write(JSON.stringify({ directory, pid: state.pid, tempRoot: state.tempRoot,
    profile: hello.profile, wrapper: { path: wrapperPath, sha256: wrapper.sha256, mode: wrapper.mode },
    initialTabIds: baseline.browser.tabs.map(tab => tab.id) }) + "\n");
} catch (error) {
  if (state) await cleanEnvironment(state);
  throw error;
} finally { await h?.detach(); client?.close(); }
