import assert from "node:assert/strict";
import { z } from "zod";
import type { WindowlessCdp } from "./windowless-cdp.js";

type Evaluator=Pick<WindowlessCdp,"evaluate">;
const Snapshot=z.array(z.object({tabId:z.number(),browserState:z.object({
  tab:z.record(z.string(),z.unknown()),window:z.object({id:z.number(),
    focused:z.boolean()}).passthrough(),page:z.record(z.string(),z.unknown()),
})}));

export async function createDisplayCover(cdp: Evaluator,worker: string,tabId: number) {
  return z.number().parse(await cdp.evaluate(worker,`(async () => {
    const tab=await chrome.tabs.get(${tabId});
    const original=await chrome.windows.get(tab.windowId);
    const cover=await chrome.windows.create({url:'about:blank',focused:true,
      left:original.left,top:original.top,width:original.width,height:original.height});
    return cover.id;
  })()`));
}

export async function snapshotDisplayWindows(cdp: Evaluator,worker: string,
  tabIds: number[],coverWindowId?: number) {
  const snapshots=Snapshot.parse(await cdp.evaluate(worker,`Promise.all(
    ${JSON.stringify(tabIds)}.map(async tabId=>{
      const tab=await chrome.tabs.get(tabId);
      const window=await chrome.windows.get(tab.windowId);
      const page=await chrome.debugger.sendCommand({tabId},'Runtime.evaluate',{
        expression:'({visibility:document.visibilityState,focused:document.hasFocus(),'+
          'width:innerWidth,height:innerHeight,dpr:devicePixelRatio})',returnByValue:true});
      return {tabId,browserState:{tab:{id:tab.id,active:tab.active,discarded:tab.discarded},
        window:{id:window.id,state:window.state,focused:window.focused},page:page.result.value}};
    }))`));
  assert.deepEqual(snapshots.map(snapshot=>snapshot.tabId),tabIds);
  if(coverWindowId !== undefined) for(const snapshot of snapshots) {
    assert.notEqual(snapshot.browserState.window.id,coverWindowId);
    assert.equal(snapshot.browserState.window.focused,false,
      "Target window must be unfocused after the owned cover window opens.");
  }
  return snapshots;
}
