import assert from "node:assert/strict";
import test from "node:test";
import { prepareHandoff, cleanupHandoffSlots }
  from "./screenshot-diagnostics-handoff-lifecycle.mjs";

test("fixture close failure still cleans both prepared owners",async()=>{
  const owners=[],cleaned=[],failure=new Error('Fixture close rejected.');
  await assert.rejects(prepareHandoff({
    prepare:async()=>{owners.push('A','B');},
    close:async()=>{throw failure;},
    cleanup:async()=>{cleaned.push(...owners);},
  }),error=>error instanceof AggregateError&&error.errors[0]===failure);
  assert.deepEqual(cleaned,['A','B']);
});

test("A identity read failure cannot prevent valid B cleanup",async()=>{
  const read=[],cleaned=[],failure=new Error('A owner unreadable.');
  await assert.rejects(cleanupHandoffSlots(['A','B'],{
    read:async label=>{read.push(label);if(label==='A')throw failure;return {label};},
    cleanup:async row=>{cleaned.push(row.label);},
  }),error=>error.errors[0].cause===failure);
  assert.deepEqual(read,['A','B']);assert.deepEqual(cleaned,['B']);
});

test("preparation, fixture and owner errors remain visible together",async()=>{
  const calls=[],failures=[new Error('prepare'),new Error('close'),new Error('owner')];
  await assert.rejects(prepareHandoff({
    prepare:async()=>{calls.push('prepare');throw failures[0];},
    close:async()=>{calls.push('close');throw failures[1];},
    cleanup:async()=>{calls.push('cleanup');throw failures[2];},
  }),error=>{assert.deepEqual(error.errors,failures);return true;});
  assert.deepEqual(calls,['prepare','close','cleanup']);
});
