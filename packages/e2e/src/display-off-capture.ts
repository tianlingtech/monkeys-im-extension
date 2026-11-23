export function displayCaptureProgram(inputs: readonly {
  variant:string;tabId:number;params:Record<string,unknown>;
}[],staticOriginalFirst: boolean) {
  return `(() => {
    globalThis.displayShots=${JSON.stringify(inputs)}.map(input=>({
      ...input,startedAt:null,domUpdatedAt:null,finishedAt:null,error:null,data:null}));
    const capture=async (shot,updateDom) => {
      try {
        if(updateDom) {
          const marker='OFF-PHASE '+shot.variant;
          await chrome.debugger.sendCommand({tabId:shot.tabId},'Runtime.evaluate',{
            expression:'document.body.style.cssText="background:#ffd54f;min-height:100vh";'+
              'document.querySelector("h1").style.fontSize="64px";'+
              'document.querySelector("h1").textContent='+JSON.stringify(marker),
            returnByValue:true});
          shot.domUpdatedAt=Date.now();
        }
        shot.startedAt=Date.now();
        const result=await chrome.debugger.sendCommand({tabId:shot.tabId},
          'Page.captureScreenshot',shot.params);
        shot.finishedAt=Date.now();shot.data=result.data;
      } catch(error) {shot.finishedAt=Date.now();shot.error=String(error);}
    };
    if(${staticOriginalFirst}) {
      void capture(displayShots[0],false);
      setTimeout(()=>{
        for(const shot of displayShots.slice(1)) void capture(shot,true);
      },2000);
    } else for(const shot of displayShots) void capture(shot,true);
    return true;
  })()`;
}
