export const logKey = "mie.screenshotDiagnostics.v1";

export function installHooks() {
  return `(() => {
    if(globalThis.diagnosticFixture)throw new Error('Fixture already installed.');
    const originals=[], events=[], held=[];
    const control={events,held,capture:'normal',storage:'normal',context:'normal'};
    const wrap=(object,key,handler)=>{
      const original=object[key]; originals.push({object,key,original});
      object[key]=(...args)=>handler(original.bind(object),args);
    };
    wrap(chrome.debugger,'sendCommand',(original,args)=>{
      const [target,method,params]=args;
      events.push({at:Date.now(),kind:'command',target,method,
        ...(method==='Page.captureScreenshot'?{params}:{})});
      if(method!=='Page.captureScreenshot')return original(...args);
      if(control.capture==='error')return Promise.reject(new Error('Fixture CDP rejected marker.'));
      if(control.capture!=='hold')return original(...args);
      let resolve,reject;
      const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
      const entry={target,params,resolve,reject,at:Date.now(),released:false};held.push(entry);
      entry.actual=original(...args).then(value=>({value}),error=>({error}));
      return promise;
    });
    for(const [object,key] of [[chrome.debugger,'attach'],[chrome.debugger,'detach'],
      [chrome.tabs,'update'],[chrome.windows,'update']])wrap(object,key,(original,args)=>{
        events.push({at:Date.now(),kind:key,args});return original(...args);
      });
    wrap(chrome.storage.local,'set',(original,args)=>{
      if(!Object.hasOwn(args[0],${JSON.stringify(logKey)}))return original(...args);
      events.push({at:Date.now(),kind:'storage-set',mode:control.storage});
      if(control.storage==='error')return Promise.reject(new Error('Fixture storage marker.'));
      if(control.storage==='hold')return new Promise((resolve,reject)=>{
        control.storageRelease=()=>original(...args).then(resolve,reject);
      });
      return original(...args);
    });
    wrap(chrome.windows,'get',(original,args)=>{
      if(control.context==='error')return Promise.reject(new Error('Fixture context marker.'));
      if(control.context==='hold')return new Promise(()=>{});
      return original(...args);
    });
    const activated=info=>events.push({at:Date.now(),kind:'activated',info});
    const focused=windowId=>events.push({at:Date.now(),kind:'focused',windowId});
    const detached=(source,reason)=>events.push({at:Date.now(),kind:'onDetach',source,reason});
    chrome.tabs.onActivated.addListener(activated);
    chrome.windows.onFocusChanged.addListener(focused);
    chrome.debugger.onDetach.addListener(detached);
    control.release=async(index,outcome)=>{
      const entry=held[index];if(!entry||entry.released)throw new Error('Invalid held entry.');
      entry.released=true;
      if(outcome==='error'){entry.reject(new Error('Fixture late CDP marker.'));return true;}
      const actual=await entry.actual;
      if(actual.error)entry.reject(actual.error);else entry.resolve(actual.value);
      return {actualSuccess:!actual.error,dataLength:actual.value?.data?.length??0};
    };
    control.restore=()=>{
      for(const entry of held)if(!entry.released){entry.released=true;
        entry.reject(new Error('Fixture restored with pending capture.'));}
      if(control.storageRelease){control.storageRelease();control.storageRelease=null;}
      for(const {object,key,original} of originals)object[key]=original;
      chrome.tabs.onActivated.removeListener(activated);
      chrome.windows.onFocusChanged.removeListener(focused);
      chrome.debugger.onDetach.removeListener(detached);
      delete globalThis.diagnosticFixture;return true;
    };
    globalThis.diagnosticFixture=control;return true;
  })()`;
}

export function readHooks() {
  return `({events:diagnosticFixture.events,held:diagnosticFixture.held.map(
    ({target,params,at,released})=>({target,params,at,released})),
    capture:diagnosticFixture.capture,storage:diagnosticFixture.storage,
    context:diagnosticFixture.context})`;
}
