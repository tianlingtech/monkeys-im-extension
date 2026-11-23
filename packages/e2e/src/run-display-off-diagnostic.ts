import assert from "node:assert/strict";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { startEnvironment, cleanEnvironment, type EnvironmentState }
  from "./environment.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { exampleClient } from "./example-needs-client.js";
import { startFollowupsFixture } from "./followups-fixture.js";
import { diagnosticCdp, installCommandTrace } from "./browser-failure-observer.js";
import { finishDisplayWatchdog, prepareDisplayWatchdog, sleepDisplayOnce,
  wakeDisplay } from "./display-off-control.js";
import type { WindowlessCdp } from "./windowless-cdp.js";
import { parseDisplayOptions } from "./display-off-options.js";
import { createDisplayCover, snapshotDisplayWindows } from "./display-off-window.js";
import { displayCaptureProgram } from "./display-off-capture.js";

const variants = ["original","no-clip","beyond","focus-off"] as const;

async function prepare(cdp: WindowlessCdp, worker: string,
  client: Awaited<ReturnType<typeof exampleClient>>, origin: string) {
  const inputs = [];
  for(const variant of variants) {
    const tabId=z.number().parse((await client.request("tabs_create",
      {url:origin,captureNetwork:true})).tabId);
    await client.request("get_page_text",{tabId});
    const page = z.object({width:z.number(),height:z.number(),dpr:z.number()})
      .parse(await cdp.evaluate(worker,`chrome.debugger.sendCommand({tabId:${tabId}},
        'Runtime.evaluate',{expression:'({width:innerWidth,height:innerHeight,'+
        'dpr:devicePixelRatio})',returnByValue:true}).then(r=>r.result.value)`));
    if(variant === "focus-off") await cdp.evaluate(worker,
      `chrome.debugger.sendCommand({tabId:${tabId}},
        'Emulation.setFocusEmulationEnabled',{enabled:false}).then(()=>true)`);
    const browserState=await cdp.evaluate(worker,`(async () => {
      const tab=await chrome.tabs.get(${tabId});
      const window=await chrome.windows.get(tab.windowId);
      const page=await chrome.debugger.sendCommand({tabId:${tabId}},'Runtime.evaluate',
        {expression:'({visibility:document.visibilityState,focused:document.hasFocus(),'+
          'width:innerWidth,height:innerHeight,dpr:devicePixelRatio})',returnByValue:true});
      return {tab:{id:tab.id,active:tab.active,discarded:tab.discarded},
        window:{id:window.id,state:window.state,focused:window.focused},page:page.result.value};
    })()`);
    inputs.push({variant,tabId,browserState,params:{format:"png",
      captureBeyondViewport:variant === "beyond",
      ...(variant === "no-clip" ? {} : {clip:{x:0,y:0,width:page.width,
        height:page.height,scale:1/page.dpr}})}});
  }
  return inputs;
}

async function experiment(cdp: WindowlessCdp, worker: string,
  inputs: Awaited<ReturnType<typeof prepare>>,directory: string,
  options: ReturnType<typeof parseDisplayOptions>,coverWindowId?: number) {
  for(const input of inputs) {
    const data=z.string().parse(await cdp.evaluate(worker,
      `chrome.debugger.sendCommand({tabId:${input.tabId}},'Page.captureScreenshot',
        ${JSON.stringify(input.params)}).then(r=>r.data)`));
    await writeFile(`${directory}/baseline-${input.variant}.png`,Buffer.from(data,"base64"));
  }
  const refreshed=await snapshotDisplayWindows(cdp,worker,
    inputs.map(input=>input.tabId),coverWindowId);
  const captureInputs=inputs.map((input,index)=>({...input,
    browserState:refreshed[index]!.browserState}));
  await writeFile(`${directory}/capture-inputs.json`,JSON.stringify(captureInputs,null,2));
  const watchdog=await prepareDisplayWatchdog(`${directory}/watchdog.json`);
  let watchdogFailure: unknown;
  void watchdog.done.catch(error=>{watchdogFailure=error;});
  const evidence: unknown[] = [];
  try {
    evidence.push({event:"display-off-command",at:Date.now(),...options,coverWindowId});
    if(watchdog.child.exitCode !== null) throw new Error("Watchdog exited before display off.");
    await sleepDisplayOnce();
    await new Promise(resolve=>setTimeout(resolve,options.captureDelayMs));
    if(watchdogFailure) throw watchdogFailure;
    await cdp.evaluate(worker,displayCaptureProgram(captureInputs,
      options.staticOriginalFirst));
    const deadline=Date.now()+35_000;
    do {
      if(watchdogFailure) throw watchdogFailure;
      const snapshot=z.array(z.record(z.string(),z.unknown())).parse(
        await cdp.evaluate(worker,
          "displayShots.map(({data,...shot})=>({...shot,dataLength:data?.length}))"));
      evidence.push({at:Date.now(),snapshot});
      await writeFile(`${directory}/shots.json`,JSON.stringify(evidence,null,2));
      if(snapshot.every(shot=>shot.finishedAt !== null)) break;
      await new Promise(resolve=>setTimeout(resolve,500));
    } while(Date.now()<deadline);
  } finally {
    await finishDisplayWatchdog(watchdog.child,watchdog.done);
  }
  const shots=z.array(z.object({variant:z.string(),data:z.string().nullable()})
    .passthrough()).parse(await cdp.evaluate(worker,"displayShots"));
  for(const shot of shots) if(shot.data) await writeFile(
    `${directory}/display-off-${shot.variant}.png`,Buffer.from(shot.data,"base64"));
  await writeFile(`${directory}/commands.json`,JSON.stringify(
    await cdp.evaluate(worker,"diagnosticCommands"),null,2));
}

async function main() {
  assert.ok(process.argv.includes("--user-approved-display-off-20s"),
    "Explicit user approval is required before this display-power experiment.");
  const options=parseDisplayOptions(process.argv.slice(2));
  const stamp=new Date().toISOString().replace(/[:.]/g,"-");
  const directory=`.e2e-test/runs/display-off-${stamp}`;
  await mkdir(directory,{recursive:true});
  await writeFile(`${directory}/options.json`,JSON.stringify(options,null,2));
  const build=await exampleBuildIdentity();
  await writeFile(`${directory}/build.json`,JSON.stringify(build,null,2));
  const fixture=await startFollowupsFixture();
  let state: EnvironmentState | undefined;
  let client: Awaited<ReturnType<typeof exampleClient>> | undefined;
  let cdp: WindowlessCdp | undefined;
  let failure: string | undefined;
  try {
    state=await startEnvironment();
    client=await exampleClient(state.socketPath);
    cdp=await diagnosticCdp(state);
    const worker=(await cdp.worker()).sessionId;
    await installCommandTrace(cdp,worker);
    const inputs=await prepare(cdp,worker,client,fixture.origin);
    await writeFile(`${directory}/inputs.json`,JSON.stringify(inputs,null,2));
    const coverWindowId=options.coverTargetWindow
      ? await createDisplayCover(cdp,worker,inputs[0]!.tabId) : undefined;
    if(coverWindowId !== undefined) await writeFile(`${directory}/cover.json`,
      JSON.stringify({coverWindowId},null,2));
    await wakeDisplay();
    await experiment(cdp,worker,inputs,directory,options,coverWindowId);
  } catch(error) {failure=String(error);process.exitCode=1;}
  finally {
    cdp?.close();client?.close();
    try {if(state) await copyFile(`${state.tempRoot}/chrome.log`,`${directory}/chrome.log`);}
    finally {try {if(state) await cleanEnvironment(state);}finally {await fixture.close();}}
    const freshness=JSON.stringify(build)===JSON.stringify(await exampleBuildIdentity());
    if(!freshness) process.exitCode=1;
    await writeFile(`${directory}/manifest.json`,JSON.stringify({failure,freshness,
      cleanup:state?"PASS":"NOT_OWNED",diagnosticComplete:!failure&&freshness},null,2));
    process.stdout.write(`Evidence: ${directory}\n`);
  }
}

main().catch(error=>{process.stderr.write(`${String(error)}\n`);process.exitCode=1;});
