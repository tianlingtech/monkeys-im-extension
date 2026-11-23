import assert from "node:assert/strict";
import net from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { ToolResponseFrameSchema } from "../../tool-defs/dist/protocol.js";
import { diagnosticCdp } from "../dist/browser-failure-observer.js";
import { readOwnedHello, delay } from "./profile-lifecycle-helpers.mjs";
import { installHooks, readHooks, logKey } from "./screenshot-diagnostics-hooks.mjs";

export const hash = bytes => createHash("sha256").update(bytes).digest("hex");
export { delay, logKey };

async function request(socketPath, tool, args) {
  return await new Promise((resolve, reject) => {
    const id=randomUUID(), socket=net.createConnection(socketPath);
    let buffer="", complete=false;
    const finish=(error,value)=>{
      if(complete)return;complete=true;clearTimeout(timer);socket.destroy();
      error?reject(error):resolve(value);
    };
    const timer=setTimeout(()=>finish(new Error('Fixture bridge timeout.')),35000);
    socket.setEncoding('utf8');socket.on('error',error=>finish(error));
    socket.on('end',()=>finish(new Error('Fixture bridge ended early.')));
    socket.on('data',chunk=>{
      buffer+=chunk;
      if(buffer.length>24000000)return finish(new Error('Fixture response too large.'));
      let index;
      while((index=buffer.indexOf('\n'))>=0){
        const line=buffer.slice(0,index);buffer=buffer.slice(index+1);
        try{
          const frame=JSON.parse(line);
          if(frame.type==='hello')socket.write(JSON.stringify({id,type:'tool_request',
            tool,args,timeout_ms:30000})+'\n');
          else{const parsed=ToolResponseFrameSchema.parse(frame);
            assert.equal(parsed.id,id);finish(null,parsed);}
        }catch(error){finish(error);}
      }
    });
  });
}

function sanitized(value) {
  if(Array.isArray(value))return value.map(sanitized);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value)
    .map(([key,item])=>[key,key==='base64'&&typeof item==='string'
      ?{sha256:hash(Buffer.from(item,'base64')),length:item.length}:sanitized(item)]));
  return value;
}

export class DiagnosticsHarness {
  calls=[]; results=[]; evidence=[]; images=[]; tabs=new Set();
  constructor(state,stateFile,directory,fixture) {
    Object.assign(this,{state,stateFile,directory,fixture});
  }
  async connect() {
    this.native=await diagnosticCdp(this.state);
    this.worker=await this.native.worker();
  }
  async evaluate(expression) {
    return await this.native.evaluate(this.worker.sessionId,expression);
  }
  async persist() {
    await writeFile(`${this.directory}/calls.json`,JSON.stringify(this.calls,null,2));
    await writeFile(`${this.directory}/results.json`,JSON.stringify(this.results,null,2));
    await writeFile(`${this.directory}/evidence.json`,JSON.stringify(this.evidence,null,2));
  }
  async call(tool,args={}) {
    const row={tool,args,startedAt:Date.now()};this.calls.push(row);
    try {const frame=await request(this.state.socketPath,tool,args);
      row.response=sanitized(frame);return frame;
    }catch(error){row.transportError=String(error);throw error;}
    finally {row.finishedAt=Date.now();row.elapsedMs=row.finishedAt-row.startedAt;}
  }
  async tool(tool,args={}) {
    const frame=await this.call(tool,args);
    assert.ok(!frame.error,JSON.stringify(frame));
    const result=frame.payload;
    return typeof result.content==='string'?JSON.parse(result.content):result;
  }
  start(tool,args={}) {
    return this.call(tool,args).then(value=>({ok:true,value}),
      error=>({ok:false,error}));
  }
  async finish(pending) {
    const result=await pending;
    if(!result.ok)throw result.error;
    return result.value;
  }
  async record(name,value) {this.evidence.push({name,at:Date.now(),value});}
  async run(name,kind,fn) {
    const result={name,kind,startedAt:Date.now()};this.results.push(result);
    try {await fn();result.status='PASS';}
    catch(error){result.status='FAIL';result.error=error.stack??String(error);}
    finally {result.finishedAt=Date.now();await this.persist();
      process.stdout.write(JSON.stringify(result)+'\n');}
    if(result.status==='FAIL')throw new Error(`Acceptance failed: ${name}`);
  }
  async create() {
    const {tabId}=await this.tool('tabs_create',{});this.tabs.add(tabId);
    await this.tool('navigate',{tabId,url:this.fixture.origin});
    await this.tool('javascript_exec',{tabId,expectedOrigin:this.fixture.origin,
      allowUnsafe:true,code:"document.title='Synthetic title private marker';"+
        "await viewportFixture.render('side');document.getElementById('row')."+
        "scrollIntoView({block:'center'});return true;"});
    return tabId;
  }
  async screenshot(tabId,name,extra={}) {
    const image=await this.tool('computer',{tabId,action:'screenshot',...extra});
    assert.equal(typeof image.base64,'string');
    const bytes=Buffer.from(image.base64,'base64');
    assert.equal(bytes.subarray(1,4).toString(),'PNG');
    assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],
      [image.width,image.height]);
    const file=`${name}.png`;await writeFile(`${this.directory}/${file}`,bytes);
    this.images.push({file,sha256:hash(bytes),diagnosticId:image.diagnosticId,
      width:image.width,height:image.height});
    return image;
  }
  async read(args={}) {return await this.tool('screenshot_diagnostics',args);}
  async saved(args={}) {
    const deadline=Date.now()+3000;let read;
    do{read=await this.read(args);
      if(read.storageStatus==='saved'&&read.records.every(row=>row.after
        ||row.callerOutcome==='pending'||row.workerId!==read.readerWorkerId))return read;
      if(read.storageError)throw new Error(`Storage error: ${read.storageError}`);
      await delay(25);
    }while(Date.now()<deadline);
    throw new Error('Diagnostic updates did not become saved.');
  }
  async clear() {assert.equal((await this.tool('screenshot_diagnostics',
    {action:'clear'})).cleared,true);}
  async hooks() {return await this.evaluate(installHooks());}
  async observe(name) {const value=await this.evaluate(readHooks());
    await this.record(name,value);return value;}
  async mode(key,value) {
    assert.ok(['capture','storage','context'].includes(key));
    await this.evaluate(`diagnosticFixture[${JSON.stringify(key)}]=`+
      `${JSON.stringify(value)};true`);
  }
  async held(count) {
    const deadline=Date.now()+3000;
    do{const n=await this.evaluate('diagnosticFixture.held.length');
      if(n===count)return;await delay(20);
    }while(Date.now()<deadline);
    throw new Error('Expected held capture count not observed.');
  }
  async release(index,outcome='success') {
    return await this.evaluate(`diagnosticFixture.release(${index},`+
      `${JSON.stringify(outcome)})`);
  }
  async restore() {
    return await this.evaluate('globalThis.diagnosticFixture?'+
      'diagnosticFixture.restore():true');
  }
  async reload() {
    await this.restore();
    const old=this.worker.targetId;
    await this.evaluate('setTimeout(()=>chrome.runtime.reload(),100);true');
    await this.native.send('Target.detachFromTarget',{sessionId:this.worker.sessionId});
    await delay(200);
    this.worker=await this.native.worker(old);
    const deadline=Date.now()+5000;let last;
    do{try{return await readOwnedHello(this.state.socketPath);}
      catch(error){last=error;await delay(100);}
    }while(Date.now()<deadline);
    throw last;
  }
  async disk() {
    return await this.evaluate(`chrome.storage.local.get(${JSON.stringify(logKey)})`);
  }
}
