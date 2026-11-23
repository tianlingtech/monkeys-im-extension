import { registerHooks } from "node:module";
import { EventEmitter } from "node:events";

const scenario=process.argv[2];
const log=[];
const realTimeout=setTimeout;
let deadline;
globalThis.displayMock={log,scenario,EventEmitter};
globalThis.setTimeout=(callback,delay,...args)=>{
  if(delay===20_000) {deadline=callback;return realTimeout(()=>{},1000);}
  return realTimeout(callback,delay,...args);
};
process.connected=true;
process.disconnect=()=>{process.connected=false;process.emit("disconnect");};
process.send=message=>{
  log.push({event:"parent-message",message});
  if(message.event === "armed") setImmediate(()=>{
    if(scenario === "parent-disconnect") process.disconnect();
    else if(scenario === "guard-after-arm") {
      globalThis.displayMock.child.exitCode=1;
      globalThis.displayMock.child.emit("exit",1);
    }
    else deadline();
  });
};
registerHooks({load(url,context,next){
  if(url === "node:child_process") return {format:"module",shortCircuit:true,source:`
    const s=globalThis.displayMock;
    export function spawn(file,args) {
      s.log.push({event:'spawn',file,args});
      const child=new s.EventEmitter();child.pid=654321;child.exitCode=null;
      s.child=child;
      child.kill=signal=>{s.log.push({event:'kill-owned',signal});child.exitCode=0;
        setImmediate(()=>child.emit('exit',0));};
      setImmediate(()=>{if(s.scenario==='guard-exits') child.exitCode=1;
        child.emit('spawn');});
      return child;
    }
    export function execFile(file,args,options,callback) {
      s.log.push({event:'execFile',file,args});
      setImmediate(()=>callback(null,{stdout:file.endsWith('pmset')
        ? 'pid 654321(caffeinate): PreventUserIdleSystemSleep' : '',stderr:''}));
    }
  `};
  if(url === "node:fs/promises") return {format:"module",shortCircuit:true,source:`
    export async function writeFile(path,text) {
      const s=globalThis.displayMock;
      s.log.push({event:'write',payload:JSON.parse(text)});
      if(s.scenario==='log-failure' && JSON.parse(text).some(e=>e.event==='wake-issued'))
        throw new Error('Synthetic log write failure');
    }
  `};
  return next(url,context);
}});
process.argv=[process.execPath,'watchdog',
  scenario === "no-flag" ? "invalid" : "--authorized-display-watchdog",'/synthetic/log'];
process.on("exit",()=>process.stdout.write(`MOCK=${JSON.stringify(log)}\n`));
await import("../dist/display-off-watchdog.js");
