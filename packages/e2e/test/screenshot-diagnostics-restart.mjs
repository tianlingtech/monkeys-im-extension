import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { readFile, writeFile, rename, rm, access } from "node:fs/promises";
import { promisify } from "node:util";
import { readEnvironmentState } from "../dist/environment.js";
import { launchBackgroundChrome } from "../dist/background-chrome.js";
import { readOwnedHello, delay } from "./profile-lifecycle-helpers.mjs";

const run=promisify(execFile);
function alive(pid) {
  try{process.kill(pid,0);return true;}
  catch(error){if(error.code==='ESRCH')return false;throw error;}
}
async function command(pid) {
  return (await run('ps',['-ww','-p',String(pid),'-o','command='])).stdout.trim();
}
async function exited(ids) {
  const deadline=Date.now()+10000;
  while(Date.now()<deadline){if(ids.every(pid=>!alive(pid)))return;await delay(100);}
  throw new Error('Owned restart processes did not exit.');
}

export async function restartOwned(h) {
  const state=h.state,hello=await readOwnedHello(state.socketPath);
  assert.deepEqual(await readEnvironmentState(h.stateFile),state);
  assert.equal((await readFile(`${state.tempRoot}/.mie-e2e-owner`,'utf8')).trim(),
    state.ownerToken);
  const original=await command(state.pid);
  assert.ok(original.startsWith(state.chromePath+' '));
  const argv=original.slice(state.chromePath.length+1).split(/\s+/);
  assert.ok(argv.includes('--user-data-dir='+state.profileDirectory));
  assert.ok(argv.every(arg=>!/["'\\]/.test(arg)), 'Restart argv must be unambiguous.');
  const rows=(await run('ps',['-axo','pid=,ppid='])).stdout.trim().split('\n')
    .map(line=>line.trim().split(/\s+/).map(Number));
  const ids=new Set([state.pid]);
  for(let size=-1;size!==ids.size;){size=ids.size;
    for(const [pid,parent] of rows)if(ids.has(parent))ids.add(pid);}
  await h.native.send('Target.detachFromTarget',{sessionId:h.worker.sessionId});
  h.native.close();h.native=undefined;
  assert.equal(await command(state.pid),original);
  process.kill(state.pid,'SIGTERM');await exited([...ids]);
  await assert.rejects(access(state.socketPath),{code:'ENOENT'});
  await access(state.profileDirectory);
  await h.record('browser-stopped-preserving-profile',{state,trackedPids:[...ids],
    allExited:true,profilePreserved:true});await h.persist();
  const logPath=`${state.tempRoot}/chrome.log`;closeSync(openSync(logPath,'a',0o600));
  const pid=await launchBackgroundChrome({chromePath:state.chromePath,args:argv,logPath,
    env:{HOME:`${state.tempRoot}/home`,TMPDIR:`${state.tempRoot}/tmp`}});
  const next={...state,pid};
  const temporary=`${h.stateFile}.restart-${process.pid}`;
  try{
    const actual=await command(pid);
    assert.ok(actual.startsWith(state.chromePath+' '));
    assert.ok(actual.includes('--user-data-dir='+state.profileDirectory));
    assert.deepEqual(await readEnvironmentState(h.stateFile),state);
    await writeFile(temporary,JSON.stringify(next),{mode:0o600,flag:'wx'});
    await rename(temporary,h.stateFile);h.state=next;
  }catch(error){
    if(alive(pid)){process.kill(pid,'SIGTERM');await exited([pid]);}
    throw error;
  }finally{await rm(temporary,{force:true});}
  const deadline=Date.now()+15000;let nextHello,last;
  do{try{nextHello=await readOwnedHello(next.socketPath);break;}
    catch(error){last=error;await delay(100);}
  }while(Date.now()<deadline);
  if(!nextHello)throw last;
  assert.equal(nextHello.profile.id,hello.profile.id);
  assert.notEqual(nextHello.profile.instanceId,hello.profile.instanceId);
  await h.connect();
  await h.record('browser-restarted',{oldPid:state.pid,state:next,
    previousProfile:hello.profile,profile:nextHello.profile});
  await writeFile(`${h.directory}/current-owned.json`,JSON.stringify(next,null,2));
}
