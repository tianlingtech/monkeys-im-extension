import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, symlink, writeFile, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wrapperSource } from "./profile-lifecycle-wrapper-source.mjs";

async function withWrapper(work) {
  const base = await mkdtemp(join(tmpdir(), "mie-wrapper-unit-"));
  const physical = join(base, "physical"), alias = join(base, "alias");
  await mkdir(join(physical, "fixture"), { recursive: true });
  await symlink(physical, alias);
  const root = join(alias, "fixture"), executable = join(root, "launch-cft.mjs");
  const config = { ownerToken: "11111111-1111-4111-8111-111111111111", tempRoot: root,
    chromePath: "/not-executed/chrome", profileDirectory: join(root, "profile"),
    registryDirectory: join(root, "registry"), fixedFlags: ["--fixture-fixed"],
    ownerStateFile: join(root, "owned-state.json"), launchPidFile: join(root, "launch-pid.json"),
    argvLog: join(root, "launch-argv.jsonl") };
  try {
    await writeFile(executable, wrapperSource(process.execPath, import.meta.resolve("zod")));
    await writeFile(join(root, "launch-runtime.json"), JSON.stringify(config));
    await writeFile(join(root, ".mie-e2e-owner"), config.ownerToken);
    await writeFile(config.ownerStateFile, JSON.stringify(config));
    await work({ root, executable, config });
  } finally { await rm(base, { recursive: true, force: true }); }
}

function invokeGuarded({ root, executable }, args) {
  const preloader = `import {writeFileSync} from 'node:fs';
    import {pathToFileURL} from 'node:url';
    process.execve=(file,args,env)=>{
      writeFileSync(${JSON.stringify(join(root, "exec-intercept.json"))},
        JSON.stringify({file,args,HOME:env.HOME,TMPDIR:env.TMPDIR}));
      throw new Error('EXEC_INTERCEPTED_NO_CHROME_STARTED');
    };
    process.argv=[process.execPath,${JSON.stringify(executable)},...${JSON.stringify(args)}];
    await import(pathToFileURL(${JSON.stringify(executable)}).href);`;
  return spawnSync(process.execPath, ["--input-type=module", "-"], {
    input: preloader, encoding: "utf8",
  });
}

test("ancestor alias canonicalization reaches guarded exec with exact logical argv", async () => {
  await withWrapper(async fixture => {
    const args = [`--user-data-dir=${fixture.config.profileDirectory}`,
      "--profile-directory=Default", "about:blank"];
    const run = invokeGuarded(fixture, args);
    assert.equal(run.status, 1); assert.match(run.stderr, /EXEC_INTERCEPTED_NO_CHROME_STARTED/);
    const captured = JSON.parse(await readFile(join(fixture.root, "exec-intercept.json"), "utf8"));
    assert.deepEqual(captured.args, [fixture.config.chromePath, "--fixture-fixed", ...args]);
    assert.equal(captured.HOME, join(fixture.root, "home"));
    assert.equal(captured.TMPDIR, join(fixture.root, "tmp"));
    const recorded = JSON.parse(await readFile(fixture.config.launchPidFile, "utf8"));
    assert.deepEqual(recorded.argv, args);
  });
});

test("invalid argv persists early failure diagnostic without PID log or exec", async () => {
  await withWrapper(async fixture => {
    const run = invokeGuarded(fixture, ["--user-data-dir=/wrong", "--profile-directory=Default",
      "about:blank"]);
    assert.equal(run.status, 1);
    const error = JSON.parse(await readFile(join(fixture.root, "launch-wrapper-error.json"), "utf8"));
    assert.equal(error.error.name, "ZodError");
    await assert.rejects(access(fixture.config.launchPidFile), { code: "ENOENT" });
    await assert.rejects(access(join(fixture.root, "exec-intercept.json")), { code: "ENOENT" });
  });
});
