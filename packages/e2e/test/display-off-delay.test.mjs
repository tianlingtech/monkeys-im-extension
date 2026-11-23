import assert from "node:assert/strict";
import { test } from "node:test";
import { parseDisplayOptions } from "../dist/display-off-options.js";
import { createDisplayCover, snapshotDisplayWindows } from "../dist/display-off-window.js";
import { runInNewContext } from "node:vm";
import { displayCaptureProgram } from "../dist/display-off-capture.js";

test("capture delay defaults to 500ms and accepts exactly 10000ms",()=>{
  assert.deepEqual(parseDisplayOptions([]),{captureDelayMs:500,coverTargetWindow:false,
    staticOriginalFirst:false});
  assert.deepEqual(parseDisplayOptions(["--capture-delay-ms=10000","--cover-target-window",
    "--static-original-first"]),{captureDelayMs:10000,coverTargetWindow:true,
    staticOriginalFirst:true});
});

test("static original receives no DOM write; other variants wait at least 2s",async()=>{
  let now=10_000;
  const calls=[],timers=[];
  const context={Date:{now:()=>now},setTimeout:(work,delay)=>timers.push({work,delay}),
    chrome:{debugger:{sendCommand:async(target,method,params)=>{
      calls.push({tabId:target.tabId,method,params,at:now});
      return {data:"synthetic-image"};
    }}}};
  const inputs=["original","no-clip","beyond","focus-off"].map((variant,index)=>
    ({variant,tabId:index+1,params:{format:"png"}}));
  runInNewContext(displayCaptureProgram(inputs,true),context);
  await Promise.resolve();
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,"Page.captureScreenshot");
  assert.equal(calls[0].tabId,1);
  assert.equal(context.displayShots[0].domUpdatedAt,null);
  assert.equal(timers[0].delay,2000);
  now+=2000;timers[0].work();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.filter(call=>call.method==="Page.captureScreenshot").length,4);
  assert.ok(calls.filter(call=>call.tabId!==1).every(call=>call.at>=12_000));
  assert.ok(context.displayShots.slice(1).every(shot=>shot.domUpdatedAt===12_000));
});
test("invalid, repeated and over-limit delays fail before execution",()=>{
  for(const args of [["--capture-delay-ms=10001"],["--capture-delay-ms=-1"],
    ["--capture-delay-ms=NaN"],["--capture-delay-ms=1000.5"],
    ["--capture-delay-ms=1000","--capture-delay-ms=2000"]]) {
    assert.throws(()=>parseDisplayOptions(args));
  }
});
test("state is read after opening the owned cover window",async()=>{
  const calls=[];
  const cdp={async evaluate(_worker,expression){
    calls.push(expression);
    if(expression.includes("chrome.windows.create")) return 99;
    return [{tabId:7,browserState:{tab:{id:7,active:false},
      window:{id:8,focused:false},page:{visibility:"visible"}}}];
  }};
  const cover=await createDisplayCover(cdp,"worker",7);
  const snapshots=await snapshotDisplayWindows(cdp,"worker",[7],cover);
  assert.equal(calls.length,2);
  assert.ok(calls[0].includes("chrome.windows.create"));
  assert.ok(calls[1].includes("chrome.windows.get"));
  assert.equal(snapshots[0].browserState.window.focused,false);
});
test("focused target or mismatched tab identity aborts before display off",async()=>{
  for(const value of [
    [{tabId:7,browserState:{tab:{},window:{id:8,focused:true},page:{}}}],
    [{tabId:9,browserState:{tab:{},window:{id:8,focused:false},page:{}}}],
  ]) await assert.rejects(snapshotDisplayWindows({evaluate:async()=>value},"worker",[7],99));
});
