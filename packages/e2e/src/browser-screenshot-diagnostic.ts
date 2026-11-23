import { writeFile } from "node:fs/promises";
import { z } from "zod";
import type { EnvironmentState } from "./environment.js";
import { exampleClient } from "./example-needs-client.js";
import type { WindowlessCdp } from "./windowless-cdp.js";
import { installCommandTrace } from "./browser-failure-observer.js";

async function tabState(cdp: WindowlessCdp, worker: string, tabId: number) {
  return cdp.evaluate(worker, `(async () => {
    const tab = await chrome.tabs.get(${tabId});
    const window = await chrome.windows.get(tab.windowId);
    const page = await chrome.debugger.sendCommand({tabId:${tabId}},
      'Runtime.evaluate', {expression:
        '({visibility:document.visibilityState,hidden:document.hidden,' +
        'width:innerWidth,height:innerHeight,dpr:devicePixelRatio,' +
        'readyState:document.readyState,focused:document.hasFocus()})',
        returnByValue:true});
    return {tab:{id:tab.id,active:tab.active,discarded:tab.discarded,
      status:tab.status,width:tab.width,height:tab.height,windowId:tab.windowId,
      windowFocused:window.focused},
      page:page.result.value};
  })()`);
}

async function nativeShot(cdp: WindowlessCdp, worker: string, tabId: number,
  params: Record<string, unknown> = {format:"png",captureBeyondViewport:false}) {
  await cdp.evaluate(worker, `(() => {
    globalThis.nativeShotResult = {startedAt:Date.now(),finishedAt:null};
    chrome.debugger.sendCommand({tabId:${tabId}}, 'Page.captureScreenshot',
      ${JSON.stringify(params)}).then(result => {
        nativeShotResult.finishedAt=Date.now();nativeShotResult.data=result.data;
      },error=>{nativeShotResult.finishedAt=Date.now();
        nativeShotResult.error=String(error);});
    return true;
  })()`);
  const deadline = Date.now() + 22_000;
  do {
    const value = z.record(z.string(), z.unknown()).parse(await cdp.evaluate(worker,
      "({...nativeShotResult,data:undefined,dataLength:nativeShotResult.data?.length})"));
    if (value.finishedAt !== null) return value;
    await new Promise(resolve => setTimeout(resolve, 500));
  } while (Date.now() < deadline);
  return { pendingAfterMs: 22_000 };
}

async function variants(cdp: WindowlessCdp, worker: string,
  client: Awaited<ReturnType<typeof exampleClient>>, directory: string, origin: string) {
  for (const variant of ["same", "no-clip", "beyond", "focus-off"]) {
    const tabId = z.number().parse((await client.request("tabs_create", {
      url: origin, captureNetwork: true,
    })).tabId);
    const evidence: Record<string, unknown> = { variant, tabId };
    try {
      await client.request("get_page_text", { tabId });
      const before = await tabState(cdp, worker, tabId);
      evidence.before = before;
      const page = z.object({page:z.object({width:z.number(),height:z.number(),
        dpr:z.number()})}).parse(before).page;
      if (variant === "focus-off") await cdp.evaluate(worker,
        `chrome.debugger.sendCommand({tabId:${tabId}},
          'Emulation.setFocusEmulationEnabled',{enabled:false}).then(()=>true)`);
      const params = {format:"png",captureBeyondViewport:variant === "beyond",
        ...(variant === "no-clip" ? {} : {clip:{x:0,y:0,width:page.width,
          height:page.height,scale:1/page.dpr}})};
      evidence.params = params;
      const result = await nativeShot(cdp, worker, tabId, params);
      evidence.result = result;
      if (result.dataLength) {
        const data = Buffer.from(z.string().parse(await cdp.evaluate(worker,
          "nativeShotResult.data")), "base64");
        await writeFile(`${directory}/variant-${variant}.png`, data);
        evidence.dimensions = {width:data.readUInt32BE(16),height:data.readUInt32BE(20)};
      }
      evidence.after = await tabState(cdp, worker, tabId);
      evidence.commands = await cdp.evaluate(worker, "diagnosticCommands");
    } finally {
      await writeFile(`${directory}/variant-${variant}.json`, JSON.stringify(evidence,null,2));
      if (variant === "focus-off") await cdp.evaluate(worker,
        `chrome.debugger.sendCommand({tabId:${tabId}},
          'Emulation.setFocusEmulationEnabled',{enabled:true}).then(()=>true)`);
      await cdp.evaluate(worker, `chrome.tabs.remove(${tabId}).then(()=>true)`);
      process.stdout.write(`Variant ${variant}: ${JSON.stringify(evidence.result)}\n`);
    }
  }
}

export async function diagnoseScreenshots(cdp: WindowlessCdp,
  state: EnvironmentState, directory: string, origin: string) {
  const client = await exampleClient(state.socketPath);
  try {
    if (process.argv.includes("--exact")) {
      return await exactSequence(cdp, client, directory, origin);
    }
    const worker = (await cdp.worker()).sessionId;
    await installCommandTrace(cdp, worker);
    const park = z.number().parse(await cdp.evaluate(worker,
      "chrome.tabs.query({active:true,lastFocusedWindow:true}).then(tabs=>tabs[0].id)"));
    if (process.argv.includes("--minimized")) {
      await cdp.evaluate(worker, `(async () => {
        const tab = await chrome.tabs.get(${park});
        await chrome.windows.update(tab.windowId,{state:'minimized'});
        return true;
      })()`);
    }
    if (process.argv.includes("--variants")) {
      return await variants(cdp, worker, client, directory, origin);
    }
    for (const captureNetwork of [false, true]) {
      for (const previouslyActive of [false, true]) {
        const name = `screenshot-network-${captureNetwork}-activated-${previouslyActive}`;
        const evidence: unknown[] = [];
        const tab = await client.request("tabs_create", { url: origin, captureNetwork });
        const tabId = z.number().parse(tab.tabId);
        try {
          await client.request("get_page_text", { tabId });
          if (previouslyActive) {
            await cdp.evaluate(worker, `chrome.tabs.update(${tabId},{active:true})`);
            await new Promise(resolve => setTimeout(resolve, 300));
            await cdp.evaluate(worker, `chrome.tabs.update(${park},{active:true})`);
            await new Promise(resolve => setTimeout(resolve, 300));
          }
          evidence.push({ before: await tabState(cdp, worker, tabId) });
          const startedAt = Date.now();
          try {
            const shot = await client.request("computer", { tabId, action: "screenshot" });
            await writeFile(`${directory}/${name}-tool.png`,
              Buffer.from(z.string().parse(shot.base64), "base64"));
            evidence.push({ tool: "PASS", startedAt, finishedAt: Date.now(),
              width: shot.width, height: shot.height });
          } catch (error) {
            evidence.push({ tool: "FAIL", startedAt, finishedAt: Date.now(),
              error: String(error) });
          }
          evidence.push({ afterTool: await tabState(cdp, worker, tabId),
            commands: await cdp.evaluate(worker, "diagnosticCommands") });
          const direct = await nativeShot(cdp, worker, tabId);
          evidence.push({ native: direct });
          if (direct.dataLength) {
            const data = z.string().parse(await cdp.evaluate(worker,
              "nativeShotResult.data"));
            await writeFile(`${directory}/${name}-native.png`, Buffer.from(data, "base64"));
          }
          evidence.push({ final: await tabState(cdp, worker, tabId),
            commands: await cdp.evaluate(worker, "diagnosticCommands") });
        } finally {
          await writeFile(`${directory}/${name}.json`, JSON.stringify(evidence, null, 2));
          await cdp.evaluate(worker, `chrome.tabs.remove(${tabId}).then(()=>true)`);
          process.stdout.write(`${name}: ${JSON.stringify(evidence.filter(item =>
            typeof item === "object" && item !== null && ("tool" in item || "native" in item)))}\n`);
        }
      }
    }
  } finally { client.close(); }
}

async function exactSequence(cdp: WindowlessCdp,
  client: Awaited<ReturnType<typeof exampleClient>>, directory: string, origin: string) {
  const evidence: unknown[] = [];
  const tabId = z.number().parse((await client.request("tabs_create", {
    url: origin, captureNetwork: true,
  })).tabId);
  await client.request("wait_for", {tabId,state:"network_idle",idleMs:180,timeoutMs:2000});
  await client.request("read_network_requests", {tabId});
  await client.request("get_page_text", {tabId});
  for (const instrumented of [false, true]) {
    const worker = instrumented ? (await cdp.worker()).sessionId : undefined;
    if (worker) {
      await installCommandTrace(cdp, worker);
      evidence.push({beforeInstrumented:await tabState(cdp,worker,tabId)});
    }
    const start = Date.now();
    try {
      const image = await client.request("computer", {tabId,action:"screenshot"});
      await writeFile(`${directory}/exact-${instrumented}.png`,
        Buffer.from(z.string().parse(image.base64),"base64"));
      evidence.push({instrumented,status:"PASS",start,end:Date.now()});
    } catch(error) {
      evidence.push({instrumented,status:"FAIL",start,end:Date.now(),error:String(error)});
    }
    if(worker) evidence.push({commands:await cdp.evaluate(worker,"diagnosticCommands"),
      afterInstrumented:await tabState(cdp,worker,tabId)});
    await writeFile(`${directory}/exact.json`,JSON.stringify(evidence,null,2));
    process.stdout.write(`${JSON.stringify(evidence.filter(item =>
      typeof item === "object" && item !== null && "status" in item))}\n`);
  }
}
