import assert from "node:assert/strict";
import { mkdir, readFile, writeFile, copyFile, access } from "node:fs/promises";
import { resolve } from "node:path";
import { startEnvironment, cleanEnvironment, readEnvironmentState }
  from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { readOwnedHello } from "./profile-lifecycle-helpers.mjs";
import { viewportFixture } from "./screenshot-viewport-fixture.mjs";
import { DiagnosticsHarness, hash } from "./screenshot-diagnostics-harness.mjs";
import { realCases, timeoutCases, faultCases, retentionCases, pendingLifecycleCase }
  from "./screenshot-diagnostics-cases.mjs";
import { restartOwned } from "./screenshot-diagnostics-restart.mjs";

const mode=process.argv[2];
assert.equal(process.argv.length,3);
assert.ok(['--frozen-090','--remaining-090','--retention-090'].includes(mode));
const directory=resolve('.e2e-test/runs/screenshot-diagnostics-'+
  new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(directory,{recursive:true});
const stateFile=`${directory}/environment.json`,errors=[];
const background='a48311dfad111e5d1cb1b2aa34075bb967cc463d91e415308e343fad1ce30819';
const manifest='6a71af62d91baa10259b4d7270b83a5dcdff61760a4462dd0ce159d24cec32bd';
const before=await exampleBuildIdentity();
assert.equal(before.hashes.find(row=>row.file.endsWith('background.js')).sha256,background);
assert.equal(hash(await readFile('packages/extension/dist/manifest.json')),manifest);
await writeFile(`${directory}/build.json`,JSON.stringify({...before,manifest},null,2));
let state,fixture,h,cleanup='NOT_STARTED',freshness='UNKNOWN';
try{
  fixture=await viewportFixture();state=await startEnvironment(stateFile);
  await writeFile(`${directory}/owned.json`,JSON.stringify(state,null,2));
  h=new DiagnosticsHarness(state,stateFile,directory,fixture);await h.connect();
  const runtime={chrome:await h.native.send('Browser.getVersion'),
    extension:await h.evaluate('chrome.runtime.getManifest().version'),
    hello:await readOwnedHello(state.socketPath)};
  assert.equal(runtime.extension,'0.9.0');
  assert.equal(runtime.hello.tool_defs_version,'0.24.0');
  await writeFile(`${directory}/runtime.json`,JSON.stringify(runtime,null,2));
  process.stdout.write(JSON.stringify({directory,phase:'started',pid:state.pid})+'\n');
  if(mode==='--frozen-090'){
    await realCases(h);
    await h.run('browser-restart-retains-saved-record','real',async()=>{
    const saved=await h.saved({diagnosticId:h.savedId});
    await restartOwned(h);const read=await h.read({diagnosticId:h.savedId});
    assert.deepEqual(read.records,saved.records);
    assert.notEqual(read.readerWorkerId,saved.readerWorkerId);
    await h.record('browser-restart-read',read);
    });
    await timeoutCases(h);
  }else{
    h.tab=await h.create();
    await h.tool('set_viewport',{tabId:h.tab,width:390,height:844});
    if(mode==='--remaining-090')await pendingLifecycleCase(h);
  }
  if(mode!=='--retention-090')await faultCases(h);
  await retentionCases(h);
}catch(error){errors.push({phase:'acceptance',error:error.stack??String(error)});}
finally{
  if(h?.native){try{await h.restore();}catch(error){errors.push({phase:'restore',error:String(error)});}}
  if(h&&h.tabs.size){try{await h.tool('tabs_close',{tabIds:[...h.tabs]});}
    catch(error){errors.push({phase:'close-tabs',error:String(error)});}}
  h?.native?.close();
  try{await fixture?.close();}catch(error){errors.push({phase:'fixture-close',error:String(error)});}
  const owned=h?.state??state;
  if(owned){
    try{await copyFile(`${owned.tempRoot}/chrome.log`,`${directory}/chrome.log`);}
    catch(error){errors.push({phase:'log-copy',error:String(error)});}
    try{
      await cleanEnvironment(owned,stateFile);
      assert.equal(await readEnvironmentState(stateFile),undefined);
      await assert.rejects(access(owned.tempRoot),{code:'ENOENT'});
      assert.throws(()=>process.kill(owned.pid,0),{code:'ESRCH'});cleanup='PASS';
      await writeFile(`${directory}/cleanup.json`,JSON.stringify({status:cleanup,
        pid:owned.pid,pidAbsent:true,tempRootAbsent:true,stateAbsent:true},null,2));
    }catch(error){cleanup='FAIL';errors.push({phase:'cleanup',error:String(error)});}
  }
  try{assert.deepEqual(await exampleBuildIdentity(),before);
    assert.equal(hash(await readFile('packages/extension/dist/manifest.json')),manifest);
    freshness='PASS';
  }catch(error){freshness='FAIL';errors.push({phase:'freshness',error:String(error)});}
  try{await h?.persist();}catch(error){errors.push({phase:'evidence',error:String(error)});}
  await writeFile(`${directory}/manifest.json`,JSON.stringify({results:h?.results??[],
    images:h?.images??[],errors,cleanup,freshness,screenshotReview:'pending',
    controlledScope:'Injected promise delivery and API/storage faults, not natural Chrome hangs.'},null,2));
  process.stdout.write(JSON.stringify({directory,errors,cleanup,freshness})+'\n');
  if(errors.length||cleanup!=='PASS'||freshness!=='PASS')process.exitCode=1;
}
