import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

async function screenshots(h) {
  const page = await h.create("screenshot-clean");
  const call = h.start("wait_for", { tabId: page.tabId, selector: "#ready",
    state: "visible", timeoutMs: 6000 });
  await h.state(page, "busy");
  await h.shot(page, "native-before-mie-screenshot");
  await h.mieShot(page, "mie-clean-no-overlay");
  await h.state(page, "busy");
  const restored = await h.snapshot(page, "after-mie-screenshot");
  assert.equal(restored.hiddenCount, 0); assert.equal(restored.host.visibility, "visible");
  await h.shot(page, "native-after-mie-screenshot");
  await h.evaluate(page, "activityFixtureReady()"); await h.finish(call);
}

async function installGate(h, tabId) {
  await h.native.evaluate(h.worker, `(() => {
    if (globalThis.activityCaptureGate) throw new Error('Capture gate already exists');
    const original=chrome.debugger.sendCommand;
    const gate={original,pending:[],calls:[]};
    globalThis.activityCaptureGate=gate;
    chrome.debugger.sendCommand=function(...args){
      if(args[0]?.tabId!==${tabId} || args[1]!=='Page.captureScreenshot')
        return original.apply(chrome.debugger,args);
      const entry={at:Date.now(),released:false};gate.calls.push(entry);
      return new Promise((resolve,reject)=>gate.pending.push(async()=>{
        entry.released=true;
        try{resolve(await original.apply(chrome.debugger,args));}
        catch(error){reject(error);}
      }));
    };
    return true;
  })()`);
}

async function releaseGate(h, all = false) {
  return await h.native.evaluate(h.worker, `(async () => {
    const gate=globalThis.activityCaptureGate;
    if(!gate) return false;
    ${all ? "chrome.debugger.sendCommand=gate.original;" : ""}
    const pending=${all ? "gate.pending.splice(0)" : "gate.pending.splice(0,1)"};
    await Promise.all(pending.map(release=>release()));
    ${all ? "delete globalThis.activityCaptureGate;" : ""}
    return true;
  })()`);
}

async function concurrent(h) {
  const page = await h.create("concurrent-screenshots");
  await installGate(h, page.tabId);
  const first = h.start("computer", { tabId: page.tabId, action: "screenshot" });
  const second = h.start("computer", { tabId: page.tabId, action: "screenshot" });
  try {
    await h.until(() => h.native.evaluate(h.worker,
      "activityCaptureGate.pending.length"), count => count === 2);
    const hidden = await h.snapshot(page, "two-captures-blocked-before-native-command");
    assert.equal(hidden.hiddenCount, 2); assert.equal(hidden.host.visibility, "hidden");
    await releaseGate(h);
    await h.until(() => h.snapshot(page, "one-capture-completed"),
      value => value.hiddenCount === 1);
    const middle = await h.snapshot(page, "must-stay-hidden");
    assert.equal(middle.host.visibility, "hidden");
    await releaseGate(h);
    const shots = await Promise.all([h.finish(first), h.finish(second)]);
    for (const [index, shot] of shots.entries()) {
      const path = `${h.directory}/mie-concurrent-${index}.png`;
      await writeFile(path, Buffer.from(shot.base64, "base64"));
      assert.equal((await h.pixels(page, path)).accent, 0);
    }
    await h.state(page, "recent");
    const after = await h.snapshot(page, "both-captures-complete");
    assert.equal(after.hiddenCount, 0); assert.equal(after.host.visibility, "visible");
    await h.shot(page, "concurrent-screenshots-restored");
    h.evidence.push({ scope: "Scoped Page.captureScreenshot timing barrier; actual PNGs unchanged" });
  } finally {
    await releaseGate(h, true);
    await Promise.all([first.promise, second.promise]);
  }
}

async function failure(h) {
  const page = await h.create("screenshot-error");
  const wait = h.start("wait_for", { tabId: page.tabId, selector: "#ready",
    state: "visible", timeoutMs: 5000 });
  await h.state(page, "busy");
  const call = h.start("computer", { tabId: page.tabId, action: "screenshot",
    clip: { x: 0, y: 0, width: 99999, height: 99999 } });
  const result = await call.promise;
  assert.equal(result.ok, false); assert.match(result.error, /clip must fit/);
  await h.state(page, "busy");
  const restored = await h.snapshot(page, "screenshot-error-restored");
  assert.equal(restored.hiddenCount, 0); assert.equal(restored.host.visibility, "visible");
  await h.shot(page, "screenshot-error-border-restored");
  await h.evaluate(page, "activityFixtureReady()"); await h.finish(wait);
}

export const screenshotCases = [
  { name: "mie-screenshot-clean-and-restored", run: screenshots },
  { name: "concurrent-screenshot-hidden-count", run: concurrent },
  { name: "screenshot-error-restore", run: failure },
];
