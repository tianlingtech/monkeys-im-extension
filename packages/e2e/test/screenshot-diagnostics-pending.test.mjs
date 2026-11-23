import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { DiagnosticsHarness } from "./screenshot-diagnostics-harness.mjs";

test("early transport rejection stays handled until later inspection", async () => {
  const h=new DiagnosticsHarness(),failure=new Error('Early transport failure.');
  h.call=async()=>{throw failure;};
  const pending=h.start('computer');
  await setImmediate();await setImmediate();
  assert.deepEqual(await pending,{ok:false,error:failure});
  let cleaned=false;
  await assert.rejects((async()=>{
    try{await h.finish(pending);}finally{cleaned=true;}
  })(),error=>error===failure);
  assert.equal(cleaned,true);
});

test("observer failure does not leave an unhandled background rejection", async () => {
  const h=new DiagnosticsHarness(),transport=new Error('Transport rejected.');
  h.call=async()=>{throw transport;};
  let pending,cleaned=false;
  await assert.rejects((async()=>{
    try{pending=h.start('computer');await setImmediate();
      throw new Error('Observer failed before finish.');
    }finally{cleaned=true;}
  })(),/Observer failed/);
  await setImmediate();assert.equal(cleaned,true);
  assert.equal((await pending).error,transport);
});

test("successful response remains unchanged through the settled wrapper", async () => {
  const h=new DiagnosticsHarness(),frame={payload:{diagnosticId:'fixture'}};
  h.call=async()=>frame;
  assert.equal(await h.finish(h.start('computer')),frame);
});
