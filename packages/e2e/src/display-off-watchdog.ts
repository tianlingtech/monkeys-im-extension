import { execFile, spawn, type ChildProcess } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";

async function preventIdleSleep() {
  const child=spawn("/usr/bin/caffeinate",["-i","-t","40"],{stdio:"ignore"});
  try {
    await new Promise<void>((resolve,reject)=>{
      child.once("spawn",resolve);child.once("error",reject);
    });
    const deadline=Date.now()+2000;
    while(Date.now()<deadline) {
      if(child.exitCode !== null) throw new Error("Idle-sleep guard exited early.");
      const {stdout}=await promisify(execFile)("/usr/bin/pmset",["-g","assertions"],
        {timeout:1500});
      if(z.string().parse(stdout).split("\n").some(line=>
        line.includes(`pid ${child.pid}(`) && line.includes("PreventUserIdleSystemSleep"))) {
        return child;
      }
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw new Error("Owned idle-sleep assertion was not observed.");
  } catch(error) {if(child.exitCode === null) child.kill("SIGTERM");throw error;}
}

function releaseGuard(child: ChildProcess) {
  if(child.exitCode === null) child.kill("SIGTERM");
}

async function main() {
  z.literal("--authorized-display-watchdog").parse(process.argv[2]);
  const log = z.string().min(1).parse(process.argv[3]);
  const idleGuard=await preventIdleSleep();
  let waking: Promise<void> | undefined;
  const events: unknown[] = [];
  const wake = (reason: string) => {
    waking ??= (async () => {
      events.push({event:"wake-issued",reason,at:Date.now()});
      try {
        await promisify(execFile)("/usr/bin/caffeinate",["-u","-t","5"],
          {timeout:8000});
        events.push({event:"wake-complete",at:Date.now()});
        if(reason === "idle-sleep-guard-exited") process.exitCode=1;
      } finally {
        try {await writeFile(log,JSON.stringify(events,null,2));}
        finally {releaseGuard(idleGuard);if(process.connected) process.disconnect?.();}
      }
    })().catch(error=>{
      process.stderr.write(`${String(error)}\n`);process.exitCode=1;
      if(process.connected) process.disconnect?.();
    });
    return waking;
  };
  const timer = setTimeout(()=>{void wake("20-second-deadline");},20_000);
  idleGuard.once("exit",()=>{if(!waking) void wake("idle-sleep-guard-exited");});
  process.once("disconnect",()=>{clearTimeout(timer);void wake("parent-disconnected");});
  process.on("message",message=>{
    if(message === "wake-now") {clearTimeout(timer);void wake("parent-finally");}
  });
  events.push({event:"armed",at:Date.now(),deadlineMs:20_000,idleGuardPid:idleGuard.pid});
  try {
    await writeFile(log,JSON.stringify(events,null,2));
    process.send?.({event:"armed"});
  } catch(error) {clearTimeout(timer);releaseGuard(idleGuard);throw error;}
}

main().catch(error=>{process.stderr.write(`${String(error)}\n`);process.exitCode=1;});
