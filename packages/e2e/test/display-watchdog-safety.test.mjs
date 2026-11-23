import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script=fileURLToPath(new URL("./display-watchdog-mock-child.mjs",import.meta.url));
function run(scenario) {
  const result=spawnSync(process.execPath,[script,scenario],{encoding:"utf8",timeout:5000});
  assert.ifError(result.error);
  const line=result.stdout.split("\n").find(value=>value.startsWith("MOCK="));
  assert.ok(line,result.stderr);
  return {status:result.status,events:JSON.parse(line.slice(5))};
}
const wakes=events=>events.filter(event=>event.event==="execFile"
  && event.file==="/usr/bin/caffeinate");

test("experiment entry rejects missing approval before creating an environment",()=>{
  const entry=fileURLToPath(new URL("../dist/run-display-off-diagnostic.js",import.meta.url));
  const result=spawnSync(process.execPath,[entry],{encoding:"utf8",timeout:5000});
  assert.ifError(result.error);assert.equal(result.status,1);
  assert.match(result.stderr,/Explicit user approval is required/);
  assert.doesNotMatch(result.stdout,/Evidence:/);
});

test("missing watchdog flag performs no power actions",()=>{
  const result=run("no-flag");
  assert.equal(result.status,1);assert.deepEqual(result.events,[]);
});
test("idle-sleep assertion is verified before armed acknowledgement",()=>{
  const result=run("deadline");
  assert.equal(result.status,0);
  assert.deepEqual(result.events[0].args,["-i","-t","40"]);
  const checked=result.events.findIndex(event=>event.file==="/usr/bin/pmset");
  const armed=result.events.findIndex(event=>event.event==="parent-message");
  assert.ok(checked>=0&&checked<armed);
  assert.deepEqual(wakes(result.events)[0].args,["-u","-t","5"]);
});
test("parent disconnect triggers independent wake",()=>{
  const result=run("parent-disconnect");
  assert.equal(result.status,0);assert.equal(wakes(result.events).length,1);
  assert.ok(result.events.some(event=>event.payload?.some(item=>
    item.reason==="parent-disconnected")));
});
test("failed log write cannot prevent the wake command",()=>{
  const result=run("log-failure");
  assert.equal(result.status,1);
  const wake=result.events.findIndex(event=>event.event==="execFile"
    &&event.file==="/usr/bin/caffeinate");
  const write=result.events.findIndex(event=>event.payload?.some(item=>
    item.event==="wake-issued"));
  assert.ok(wake>=0&&wake<write);
});
test("failed idle-sleep guard never arms",()=>{
  const result=run("guard-exits");
  assert.equal(result.status,1);
  assert.ok(!result.events.some(event=>event.event==="parent-message"));
  assert.equal(wakes(result.events).length,0);
});
test("idle-sleep guard failure after arming wakes and reports failure",()=>{
  const result=run("guard-after-arm");
  assert.equal(result.status,1);assert.equal(wakes(result.events).length,1);
});
