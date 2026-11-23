import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, copyFile, access } from "node:fs/promises";
import { resolve, join } from "node:path";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, readEnvironmentState }
  from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { readOwnedHello } from "./profile-lifecycle-helpers.mjs";
import { viewportFixture } from "./screenshot-viewport-fixture.mjs";
import { DiagnosticsHarness, hash } from "./screenshot-diagnostics-harness.mjs";
import { prepareHandoff, cleanupHandoffSlots }
  from "./screenshot-diagnostics-handoff-lifecycle.mjs";

const [mode,argument]=z.tuple([z.enum(['prepare','cleanup']),z.string().optional()])
  .parse([process.argv[2],process.argv[3]]);
const directory=mode==='prepare'?resolve('.e2e-test/runs/screenshot-diagnostics-handoff-'+
  new Date().toISOString().replace(/[:.]/g,'-')):resolve(z.string().parse(argument));
assert.ok(directory.startsWith(resolve('.e2e-test/runs')+'/screenshot-diagnostics-handoff-'));
const profiles=[];
let fixture;

async function cleanup(rows) {
  const errors=[];
  for(const row of rows){
    try{await copyFile(`${row.state.tempRoot}/chrome.log`,
      `${directory}/${row.label}/chrome.log`);}
    catch(error){errors.push({label:row.label,phase:'log-copy',error:String(error)});}
    try{
      await cleanEnvironment(row.state,row.stateFile);
      assert.equal(await readEnvironmentState(row.stateFile),undefined);
      await assert.rejects(access(row.state.tempRoot),{code:'ENOENT'});
      assert.throws(()=>process.kill(row.state.pid,0),{code:'ESRCH'});
      await writeFile(`${directory}/${row.label}/cleanup.json`,JSON.stringify({
        status:'PASS',pid:row.state.pid,pidAbsent:true,tempRootAbsent:true,stateAbsent:true},null,2));
    }catch(error){errors.push({label:row.label,phase:'cleanup',error:String(error)});}
  }
  if(errors.length)throw new AggregateError(errors,'Handoff cleanup incomplete.');
}

async function cleanupReceipt(operation) {
  try{
    await operation();
    await writeFile(`${directory}/cleanup.json`,JSON.stringify({status:'PASS'},null,2));
  }catch(error){
    const serialize=value=>({message:String(value),
      ...(value.cause?{cause:serialize(value.cause)}:{}),
      ...(value.errors?{errors:value.errors.map(serialize)}:{})});
    await writeFile(`${directory}/cleanup.json`,JSON.stringify({status:'FAIL',
      error:serialize(error)},null,2));
    throw error;
  }
}

async function prepare(label) {
  const target=join(directory,label);await mkdir(target,{recursive:true});
  const stateFile=join(target,'environment.json');
  const state=await startEnvironment(stateFile);
  const row={label,state,stateFile};profiles.push(row);
  await writeFile(join(target,'owned.json'),JSON.stringify(state,null,2));
  const h=new DiagnosticsHarness(state,stateFile,target,fixture);
  try{
    await h.connect();
    row.hello=await readOwnedHello(state.socketPath);
    assert.equal(row.hello.profile.name,'default');
    row.tabId=await h.create();
    await h.tool('set_viewport',{tabId:row.tabId,width:390,height:844});
    await h.clear();const baseline=await h.read();assert.equal(baseline.count,0);
    assert.equal(baseline.storageStatus,'saved');
    assert.equal(await h.evaluate('globalThis.diagnosticFixture===undefined'),true);
    await writeFile(join(target,'baseline.json'),JSON.stringify({diagnostics:baseline,
      hooksInstalled:false,at:Date.now()},null,2));
    row.origin=fixture.origin;
    row.config={HOME:join(state.tempRoot,'home'),TMPDIR:join(state.tempRoot,'tmp'),
      MIE_BRIDGE_SOCKET:state.socketPath,
      MIE_PROFILE_REGISTRY_DIR:join(state.tempRoot,'home/.config/mie/profiles')};
    await writeFile(join(target,'config.json'),JSON.stringify(row.config,null,2));
    const registryPath=join(row.config.MIE_PROFILE_REGISTRY_DIR,`${row.hello.profile.id}.json`);
    const registry=JSON.parse(await readFile(registryPath,'utf8'));
    assert.deepEqual(registry.profile,row.hello.profile);
    await writeFile(join(target,'hello.json'),JSON.stringify(row.hello,null,2));
    await h.persist();
    await h.native.send('Target.detachFromTarget',{sessionId:h.worker.sessionId});
  }finally{h.native?.close();}
}

if(mode==='cleanup'){
  await cleanupReceipt(()=>cleanupHandoffSlots(['A','B'],{read:async label=>{
    const target=join(directory,label),stateFile=join(target,'environment.json');
    const expected=JSON.parse(await readFile(join(target,'owned.json'),'utf8'));
    const current=await readEnvironmentState(stateFile);
    if(current)assert.deepEqual(current,expected);
    return {label,state:expected,stateFile};
  },cleanup:row=>cleanup([row])}));
  process.stdout.write(JSON.stringify({directory,cleanup:'PASS'})+'\n');
}else{
  await mkdir(directory,{recursive:true,mode:0o700});
  const before=await exampleBuildIdentity();
  assert.equal(before.hashes.find(row=>row.file.endsWith('background.js')).sha256,
    'a48311dfad111e5d1cb1b2aa34075bb967cc463d91e415308e343fad1ce30819');
  assert.equal(hash(await readFile('packages/extension/dist/manifest.json')),
    '6a71af62d91baa10259b4d7270b83a5dcdff61760a4462dd0ce159d24cec32bd');
  try{await prepareHandoff({prepare:async()=>{
    fixture=await viewportFixture();await prepare('A');await prepare('B');
    assert.notEqual(profiles[0].hello.profile.id,profiles[1].hello.profile.id);
    assert.deepEqual(await exampleBuildIdentity(),before);
    await writeFile(join(directory,'build.json'),JSON.stringify(before,null,2));
    await writeFile(join(directory,'handoff.json'),JSON.stringify({profiles,
      discoveryScope:'Two independent SDK environments and live profile UUIDs. No shared-server name routing claim.',
      fixtureScope:'Pages already loaded; fixture server closes at handoff. Do not navigate or reload.',
      hooksSource:resolve('packages/e2e/test/screenshot-diagnostics-hooks.mjs'),
      hooksSha256:hash(await readFile('packages/e2e/test/screenshot-diagnostics-hooks.mjs')),
      ownerCleanup:'node packages/e2e/test/screenshot-diagnostics-handoff.mjs cleanup '+directory,
    },null,2));
  },close:()=>fixture?.close(),
  cleanup:()=>cleanupReceipt(()=>cleanup(profiles))});
  }catch(error){
    await writeFile(join(directory,'prepare-error.json'),JSON.stringify({
      error:String(error),causes:error.errors?.map(cause=>({message:String(cause),
        stack:cause.stack}))},null,2));
    throw error;
  }
  process.stdout.write(JSON.stringify({directory,profiles:profiles.map(row=>({
    label:row.label,pid:row.state.pid,profile:row.hello.profile,tabId:row.tabId}))})+'\n');
}
