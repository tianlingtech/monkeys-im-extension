import { execFile, spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export async function wakeDisplay() {
  await promisify(execFile)("/usr/bin/caffeinate",["-u","-t","5"],{timeout:8000});
}

export async function prepareDisplayWatchdog(log: string) {
  const child = spawn(process.execPath,[fileURLToPath(new URL(
    "./display-off-watchdog.js",import.meta.url)),
  "--authorized-display-watchdog",log],{detached:true,
    stdio:["ignore","ignore","pipe","ipc"]});
  child.stderr?.on("data",data=>process.stderr.write(data));
  const done = new Promise<void>((resolve,reject)=>{
    child.once("error",reject);
    child.once("exit",code=>code === 0 ? resolve()
      : reject(new Error(`Display watchdog exited with ${code}.`)));
  });
  void done.catch(()=>undefined);
  try {
    await new Promise<void>((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("Watchdog did not arm.")),3000);
      child.once("error",error=>{clearTimeout(timer);reject(error);});
      child.once("message",message=>{
        clearTimeout(timer);
        if((message as {event?:string})?.event === "armed") resolve();
        else reject(new Error("Invalid watchdog acknowledgement."));
      });
    });
  } catch(error) {
    await finishDisplayWatchdog(child,done);
    throw error;
  }
  return {child,done};
}

export async function finishDisplayWatchdog(child: ChildProcess,
  done: Promise<void>) {
  try {if(child.connected) child.send("wake-now");}
  finally {
    try {await wakeDisplay();}
    finally {await done;}
  }
}

export async function sleepDisplayOnce() {
  await promisify(execFile)("/usr/bin/pmset",["displaysleepnow"],{timeout:3000});
}
