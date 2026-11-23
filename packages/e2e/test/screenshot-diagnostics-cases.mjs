import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { delay, logKey } from "./screenshot-diagnostics-harness.mjs";

const timeoutMessage='CDP Page.captureScreenshot timed out after 20000ms.';
function failure(frame,message) {
  assert.equal(frame.error?.code,'TOOL_ERROR');
  assert.equal(frame.error.message,message);
  assert.match(frame.error.data.diagnosticId,/^[a-f0-9-]{36}$/);
  return frame.error.data.diagnosticId;
}
function privateFree(value) {
  const text=JSON.stringify(value);
  for(const marker of ['Synthetic title private marker','127.0.0.1',
    'Fixture CDP rejected marker.','Fixture late CDP marker.',
    'Fixture storage marker.','base64','data:image','viewportFixture'])
    assert.ok(!text.includes(marker),`Persisted private marker: ${marker}`);
}

export async function realCases(h) {
  await h.run('read-without-attach-or-activation','real',async()=>{
    await h.hooks();
    const before=await h.evaluate(`(async()=>({tabs:await chrome.tabs.query({}),
      windows:await chrome.windows.getAll(),targets:await chrome.debugger.getTargets()}))()`);
    assert.equal((await h.read()).count,0);
    assert.equal((await h.read({diagnosticId:randomUUID()})).matched,0);
    const observation=await h.observe('read-empty-side-effects');
    assert.deepEqual(observation.events,[]);
    const after=await h.evaluate(`(async()=>({tabs:await chrome.tabs.query({}),
      windows:await chrome.windows.getAll(),targets:await chrome.debugger.getTargets()}))()`);
    assert.deepEqual(after,before);await h.record('read-empty-inventory',after);
    await h.restore();
  });
  h.tab=await h.create();
  await h.tool('set_viewport',{tabId:h.tab,width:390,height:844});
  await h.run('real-full-and-clip-metadata','real',async()=>{
    const native=await h.evaluate(`(async()=>{const tab=await chrome.tabs.get(${h.tab});
      const window=await chrome.windows.get(tab.windowId);
      return {tabActive:tab.active,windowFocused:window.focused};})()`);
    await h.record('normal-native-context',native);
    const whole=await h.screenshot(h.tab,'normal-full');
    const clipped=await h.screenshot(h.tab,'normal-clip',
      {clip:{x:0,y:300,width:390,height:400}});
    assert.notEqual(whole.diagnosticId,clipped.diagnosticId);
    const read=await h.saved({limit:100});await h.record('normal-read',read);
    assert.equal(read.records.length,2);h.savedId=whole.diagnosticId;
    for(const row of read.records){
      assert.equal(row.extensionVersion,'0.9.0');
      assert.equal(row.toolDefsVersion,'0.24.0');
      assert.equal(row.callerOutcome,'success');assert.equal(row.cdpOutcome,'success');
      assert.equal(row.cdpLate,false);assert.ok(row.cdpSentAt>=row.requestedAt);
      assert.ok(row.cdpFinishedAt>=row.cdpSentAt);
      assert.ok(row.callerFinishedAt>=row.cdpFinishedAt);
      assert.equal(row.before.tab.active,native.tabActive);
      assert.equal(row.before.window.focused,native.windowFocused);
      assert.equal(row.viewport.width,390);assert.equal(row.viewport.height,844);
      assert.equal(row.captureParams.clip.y,row.viewport.scrollY+(row.input.clip?.y??0));
      assert.equal(row.captureParams.clip.scale,1/row.viewport.dpr);
    }
    privateFree(await h.disk());
    await h.hooks();const start=await h.evaluate('diagnosticFixture.events.length');
    await h.read({diagnosticId:h.savedId});
    assert.equal((await h.observe('read-existing-side-effects')).events.length,start);
    await h.restore();
  });
  await h.run('closed-tab-record-remains-readable','real',async()=>{
    await h.tool('tabs_close',{tabIds:[h.tab]});h.tabs.delete(h.tab);
    const read=await h.saved({diagnosticId:h.savedId});
    assert.equal(read.records.length,1);assert.ok(read.records[0].tabRemovedAt);
    assert.ok(read.records[0].debuggerDetachedAt);h.oldWorker=read.readerWorkerId;
    await h.record('closed-tab-read',read);
  });
  await h.run('reload-retains-saved-record','real',async()=>{
    await h.saved({diagnosticId:h.savedId});
    await h.reload();const read=await h.saved({diagnosticId:h.savedId});
    assert.equal(read.records.length,1);assert.notEqual(read.readerWorkerId,h.oldWorker);
    assert.equal(read.records[0].workerId,h.oldWorker);
    await h.record('reload-read',read);
  });
}

export async function timeoutCases(h) {
  h.tab=await h.create();await h.tool('set_viewport',{tabId:h.tab,width:390,height:844});
  await h.hooks();await h.mode('capture','hold');
  await h.run('timeout-concurrent-late-success-error','controlled',async()=>{
    const one=h.start('computer',{tabId:h.tab,action:'screenshot'});
    await h.held(1);
    const two=h.start('computer',{tabId:h.tab,action:'screenshot',
      clip:{x:0,y:300,width:390,height:400}});
    await h.held(2);
    const [first,second]=await Promise.all([h.finish(one),h.finish(two)]);
    const ids=[failure(first,timeoutMessage),failure(second,timeoutMessage)];
    assert.notEqual(...ids);
    for(const id of ids){const read=await h.saved({diagnosticId:id});
      assert.equal(read.records[0].callerOutcome,'timeout');
      assert.equal(read.records[0].cdpOutcome,'pending');
      assert.ok(read.records[0].cdpTimedOutAt);await h.record('timed-out-pending',read);}
    await h.release(1,'error');const actual=await h.release(0);
    assert.equal(actual.actualSuccess,true);assert.ok(actual.dataLength>100);
    for(const [index,id] of ids.entries()){
      const read=await h.saved({diagnosticId:id});const row=read.records[0];
      assert.equal(row.callerOutcome,'timeout');assert.equal(row.cdpLate,true);
      assert.equal(row.cdpOutcome,index===0?'success':'error');
      assert.ok(row.cdpFinishedAt>=row.cdpTimedOutAt);
      assert.equal(Boolean(row.input.clip),index===1);await h.record('late-result',read);
    }
    const observed=await h.observe('controlled-timeout-observer');
    assert.equal(observed.events.filter(row=>row.method==='Page.captureScreenshot').length,2);
    assert.equal(observed.events.filter(row=>['activated','focused'].includes(row.kind)).length,0);
    privateFree(await h.disk());
  });
  await h.run('clear-prevents-late-resurrection','controlled',async()=>{
    const request=h.start('computer',{tabId:h.tab,action:'screenshot'});await h.held(3);
    const pending=(await h.read()).records.find(row=>row.callerOutcome==='pending');
    assert.ok(pending);await h.clear();assert.equal((await h.read()).count,0);
    assert.equal((await h.release(2)).actualSuccess,true);
    const frame=await h.finish(request);assert.ok(!frame.error);
    assert.equal(frame.payload.diagnosticStatus,'unavailable');
    await delay(100);assert.equal((await h.saved()).count,0);
    await h.record('after-clear-late',await h.disk());
    await h.restore();await h.reload();assert.equal((await h.read()).count,0);
    const image=await h.screenshot(h.tab,'after-clear-new');
    assert.notEqual(image.diagnosticId,pending.diagnosticId);
    assert.equal((await h.saved()).count,1);
  });
  await pendingLifecycleCase(h);
}

export async function pendingLifecycleCase(h) {
  await h.run('pending-detach-and-close-annotations','controlled',async()=>{
    await h.hooks();await h.mode('capture','hold');
    const request=h.start('computer',{tabId:h.tab,action:'screenshot'});await h.held(1);
    const pending=(await h.read()).records.find(row=>row.callerOutcome==='pending');
    await h.evaluate(`chrome.debugger.detach({tabId:${h.tab}}).then(()=>true)`);
    await delay(100);
    await h.record('explicit-detach-observation',{
      hooks:await h.observe('explicit-detach-events'),
      read:await h.read({diagnosticId:pending.diagnosticId})});
    await h.evaluate(`chrome.debugger.attach({tabId:${h.tab}},'1.3').then(()=>true)`);
    await h.evaluate(`chrome.tabs.remove(${h.tab}).then(()=>true)`);h.tabs.delete(h.tab);
    let observed;const deadline=Date.now()+1000;
    do{observed=await h.read({diagnosticId:pending.diagnosticId});
      if(observed.records[0].tabRemovedAt&&observed.records[0].debuggerDetachedAt)break;
      await delay(20);
    }while(Date.now()<deadline);
    assert.equal(observed.records[0].cdpOutcome,'pending');
    assert.equal(observed.records[0].callerOutcome,'pending');
    assert.ok(observed.records[0].debuggerDetachedAt);
    assert.ok(observed.records[0].tabRemovedAt);
    const hooks=await h.observe('browser-initiated-detach-events');
    assert.ok(hooks.events.some(row=>row.kind==='onDetach'&&row.source.tabId===h.tab));
    await h.record('pending-closed',observed);
    await h.release(0,'error');const frame=await h.finish(request);
    failure(frame,'Fixture late CDP marker.');
    const final=await h.saved({diagnosticId:pending.diagnosticId});
    assert.equal(final.records[0].cdpOutcome,'error');
    assert.equal(final.records[0].callerOutcome,'error');
    await h.record('closed-controlled-result',final);await h.restore();
  });
}

export async function faultCases(h) {
  h.tab=await h.create();await h.tool('set_viewport',{tabId:h.tab,width:390,height:844});
  await h.clear();await h.hooks();
  await h.run('context-timeout-and-error-preserve-real-images','controlled',async()=>{
    for(const [mode,status] of [['hold','timeout'],['error','unavailable']]){
      await h.mode('context',mode);const shot=await h.screenshot(h.tab,`context-${mode}`);
      await delay(130);const read=await h.saved({diagnosticId:shot.diagnosticId});
      assert.equal(read.records[0].before.status,status);
      assert.equal(read.records[0].after.status,status);await h.record(`context-${mode}`,read);
    }
    await h.mode('context','normal');
  });
  await h.run('storage-error-preserves-success-and-original-failure','controlled',async()=>{
    await h.mode('storage','error');
    const shot=await h.screenshot(h.tab,'storage-error-real-image');
    assert.equal(shot.diagnosticStatus,'unavailable');
    assert.equal((await h.read()).storageError,'write_failed');
    await h.mode('capture','error');
    const frame=await h.call('computer',{tabId:h.tab,action:'screenshot'});
    failure(frame,'Fixture CDP rejected marker.');
    assert.equal(frame.error.data.diagnosticStatus,'unavailable');
    const read=await h.read();privateFree(read);await h.record('storage-error-read',read);
    await h.restore();await h.clear();assert.equal((await h.read()).storageStatus,'saved');
  });
  await h.run('stalled-write-clear-unconfirmed-then-recovers','controlled',async()=>{
    await h.hooks();await h.mode('storage','hold');
    const shot=await h.screenshot(h.tab,'storage-pending-real-image');
    assert.equal(shot.diagnosticStatus,'pending');
    const clear=await h.call('screenshot_diagnostics',{action:'clear'});
    assert.match(clear.error?.message,/not confirmed/);
    const pending=await h.read();assert.equal(pending.count,0);
    assert.equal(pending.pendingWrite,true);await h.record('clear-unconfirmed',pending);
    await h.mode('storage','normal');
    await h.evaluate('diagnosticFixture.storageRelease();'+
      'diagnosticFixture.storageRelease=null;true');
    assert.equal((await h.saved()).count,0);await h.restore();
  });
}

export async function retentionCases(h) {
  await h.run('retention-buckets-expiry-and-old-worker-annotations','controlled',async()=>{
    await h.clear();const now=Date.now(),oldWorker=randomUUID();
    const base={tabId:h.tab,workerId:oldWorker,workerStartedAt:now-10000,
      extensionVersion:'0.9.0',toolDefsVersion:'0.24.0',chromeVersionHint:'152.0.0.0',
      input:{format:'png',scale:1},cdpOutcome:'not_sent'};
    const records=Array.from({length:150},(_,index)=>({...base,diagnosticId:randomUUID(),
      requestedAt:now-1000+index,
      callerOutcome:index<50?'success':index<100?'error':'pending'}));
    await h.evaluate(`chrome.storage.local.set({${JSON.stringify(logKey)}:`+
      `${JSON.stringify({version:1,records})}}).then(()=>true)`);
    await h.reload();const baseline=await h.read({limit:150});
    assert.equal(baseline.count,150);assert.equal(baseline.records.length,150);
    assert.equal(baseline.maxSuccessRecords,50);assert.equal(baseline.maxFailureRecords,50);
    assert.equal(baseline.maxPendingRecords,50);
    assert.equal(Object.hasOwn(baseline,'maxExceptionalRecords'),false);
    assert.equal((await h.read()).records.length,20);
    assert.ok((await h.call('screenshot_diagnostics',{limit:151})).error);
    await h.record('150-record-baseline',baseline);
    await h.screenshot(h.tab,'retention-real-image');
    let current=await h.saved({limit:150});
    assert.equal(current.count,149);
    assert.equal(current.records.filter(row=>row.callerOutcome==='success').length,50);
    assert.equal(current.records.filter(row=>row.callerOutcome==='pending').length,49);
    const ids=(rows,outcome)=>rows.filter(row=>row.callerOutcome===outcome)
      .map(row=>row.diagnosticId).sort();
    assert.deepEqual(ids(current.records,'error'),ids(records,'error'));
    assert.ok(!current.records.some(row=>row.diagnosticId===records[0].diagnosticId));
    assert.ok(!current.records.some(row=>row.diagnosticId===records[100].diagnosticId));
    await h.record('retention-after-real-success',current);
    const successes=ids(current.records,'success');
    await h.hooks();await h.mode('capture','error');
    failure(await h.call('computer',{tabId:h.tab,action:'screenshot'}),
      'Fixture CDP rejected marker.');
    current=await h.saved({limit:150});
    assert.deepEqual(ids(current.records,'success'),successes);
    assert.equal(ids(current.records,'error').length,50);
    assert.ok(!current.records.some(row=>row.diagnosticId===records[50].diagnosticId));
    await h.record('retention-after-controlled-failure',current);
    const failures=ids(current.records,'error');await h.mode('capture','hold');
    const one=h.start('computer',{tabId:h.tab,action:'screenshot'});await h.held(1);
    const two=h.start('computer',{tabId:h.tab,action:'screenshot'});await h.held(2);
    current=await h.read({limit:150});assert.equal(current.count,150);
    assert.equal(ids(current.records,'pending').length,50);
    assert.deepEqual(ids(current.records,'success'),successes);
    assert.deepEqual(ids(current.records,'error'),failures);
    assert.ok(!current.records.some(row=>row.diagnosticId===records[101].diagnosticId));
    await h.record('pending-cap-does-not-evict-outcomes',current);
    await h.evaluate(`chrome.tabs.remove(${h.tab}).then(()=>true)`);h.tabs.delete(h.tab);
    const closed=await h.read({limit:150});
    assert.ok(closed.records.filter(row=>row.workerId===oldWorker)
      .every(row=>row.tabRemovedAt===undefined));
    await h.record('retention-after-close',closed);
    await h.release(0,'error');await h.release(1,'error');
    await Promise.all([h.finish(one),h.finish(two)]);await h.restore();await h.clear();
    const ttl=7*24*60*60*1000;
    const expiry=[{...records[0],requestedAt:Date.now()-ttl},
      {...records[1],requestedAt:Date.now()-ttl+60000}];
    await h.evaluate(`chrome.storage.local.set({${JSON.stringify(logKey)}:`+
      `${JSON.stringify({version:1,records:expiry})}}).then(()=>true)`);
    await h.reload();current=await h.saved({limit:100});
    assert.deepEqual(current.records.map(row=>row.diagnosticId),[expiry[1].diagnosticId]);
    await h.record('expiry-loaded',current);await h.clear();
  });
  await h.run('corrupt-load-visible-and-recoverable','controlled',async()=>{
    await h.evaluate(`chrome.storage.local.set({${JSON.stringify(logKey)}:`+
      `{version:1,records:[{url:'Synthetic corruption marker'}]}}).then(()=>true)`);
    await h.reload();const read=await h.read();
    assert.equal(read.storageError,'load_failed');assert.equal(read.storageStatus,'unavailable');
    assert.deepEqual(read.records,[]);assert.ok(!JSON.stringify(read).includes('corruption'));
    h.tab=await h.create();await h.tool('set_viewport',{tabId:h.tab,width:390,height:844});
    const image=await h.screenshot(h.tab,'load-error-real-image');
    assert.equal(image.diagnosticStatus,'unavailable');
    await h.record('load-failure',read);await h.clear();
    assert.equal((await h.read()).storageStatus,'saved');
  });
}
