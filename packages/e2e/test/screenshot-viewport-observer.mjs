import { writeFile } from "node:fs/promises";
import { z } from "zod";

export async function pageMetrics(native, worker, tabId) {
  const expression = `({at:Date.now(),url:location.href,
    readyState:document.readyState,visibility:document.visibilityState,hidden:document.hidden,
    documentHasFocus:document.hasFocus(),activeElement:document.activeElement?.tagName,
    width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollX,scrollY,
    scrollHeight:document.documentElement.scrollHeight,
    panel:window.viewportFixture?.panel,generation:window.viewportFixture?.generation,
    row:document.getElementById('row')?.getBoundingClientRect().toJSON()??null,
    overlayHidden:window[Symbol.for('mie.visual-feedback')]?.hiddenCount??null})`;
  return await native.evaluate(worker, `(async()=>{
    const tab=await chrome.tabs.get(${tabId}),win=await chrome.windows.get(tab.windowId);
    const snapshot=await chrome.debugger.sendCommand({tabId:${tabId}},'Runtime.evaluate',{
      expression:${JSON.stringify(expression)},
      returnByValue:true});
    if(snapshot.exceptionDetails)throw new Error(JSON.stringify(snapshot.exceptionDetails));
    return {tab:{id:tab.id,active:tab.active,discarded:tab.discarded,status:tab.status,
      windowId:tab.windowId},window:{id:win.id,focused:win.focused,state:win.state},
      page:snapshot.result.value};
  })()`);
}

export async function nativeComparison(native, worker, tabId, params, directory, name) {
  await native.evaluate(worker, `(() => {
    if(!globalThis.viewportComparisons)globalThis.viewportComparisons={};
    const record={startedAt:Date.now(),finishedAt:null,error:null};
    viewportComparisons[${JSON.stringify(name)}]=record;
    chrome.debugger.sendCommand({tabId:${tabId}},'Page.captureScreenshot',${JSON.stringify(params)})
      .then(value=>{record.finishedAt=Date.now();record.data=value.data;},
        error=>{record.finishedAt=Date.now();record.error=String(error);});
    return true;
  })()`);
  const deadline = Date.now() + 25000;
  let record;
  do {
    record = await native.evaluate(worker,
      `(() => {const {data,...record}=viewportComparisons[${JSON.stringify(name)}];
        return {...record,dataLength:data?.length??0};})()`);
    if (record.finishedAt !== null) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  } while (Date.now() < deadline);
  if (record.dataLength) {
    const base64 = z.string().parse(await native.evaluate(worker,
      `viewportComparisons[${JSON.stringify(name)}].data`));
    const bytes = Buffer.from(base64, "base64");
    await writeFile(`${directory}/${name}.png`, bytes);
    record.dimensions = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  }
  return { name, params, ...record, pendingAt25s: record.finishedAt === null,
    scope: "Raw chrome.debugger Page.captureScreenshot; no MIE tool wrapper" };
}
