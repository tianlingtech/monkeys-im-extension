import assert from "node:assert/strict";
import { delay } from "./agent-activity-harness.mjs";

async function interaction(h) {
  const page = await h.create("interaction-ax");
  const before = await h.content(page);
  await h.evaluate(page, "document.getElementById('edit').focus(); true");
  const call = h.start("wait_for", { tabId: page.tabId, selector: "#ready",
    state: "visible", timeoutMs: 6000 });
  await h.state(page, "busy");
  assert.equal((await h.snapshot(page, "focus-not-stolen")).activeElement, "edit");
  const active = await h.content(page);
  assert.doesNotMatch(JSON.stringify(active.ax), /MIE 正在操作|MIE 刚刚操作|请勿干预/);
  assert.equal(active.body.text, before.body.text);
  for (const id of ["edge-top", "edge-left", "edge-right"]) {
    const point = await h.evaluate(page, `(() => {
      const rect=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
      const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      return {x,y,hit:document.elementFromPoint(x,y)?.id}; })()`);
    assert.equal(point.hit, id);
    await h.native.send("Input.dispatchMouseEvent", {
      type: "mousePressed", button: "left", clickCount: 1, x: point.x, y: point.y,
    }, page.sessionId);
    await h.native.send("Input.dispatchMouseEvent", {
      type: "mouseReleased", button: "left", clickCount: 1, x: point.x, y: point.y,
    }, page.sessionId);
    const events = await h.evaluate(page, "activityFixtureState.clicks");
    assert.equal(events.at(-1).id, id); assert.equal(events.at(-1).trusted, true);
  }
  await h.evaluate(page, "document.getElementById('edit').focus(); true");
  await h.native.send("Input.insertText", { text: "native-input" }, page.sessionId);
  assert.equal(await h.evaluate(page, "document.getElementById('edit').value"), "native-input");
  await h.shot(page, "overlay-allows-edge-click-and-input");
  h.evidence.push({ fixture: await h.evaluate(page, "activityFixtureState"),
    ax: active.ax, originalBody: before.body.text });
  await h.evaluate(page, "activityFixtureReady()"); await h.finish(call);
}

async function frame(h, cross) {
  const page = await h.create(cross ? "oopif-host" : "frame-host");
  const url = h.fixture.origin.replace("127.0.0.1", cross ? "localhost" : "127.0.0.1")
    + "/frame?id=child";
  await h.evaluate(page, `(async()=>{await new Promise((resolve,reject)=>{
    const node=document.createElement('iframe');node.style.width='600px';
    node.style.height='300px';node.onload=resolve;
    node.onerror=()=>reject(new Error('Frame failed'));node.src=${JSON.stringify(url)};
    document.body.append(node);});return true;})()`);
  const { frames } = JSON.parse((await h.tool("get_page_text", {
    tabId: page.tabId, includeFrames: true,
  })).content);
  const child = frames.find(row => row.url === url);
  assert.ok(child);
  let childPage;
  if (cross) {
    const { targetInfos } = await h.native.send("Target.getTargets");
    assert.ok(targetInfos.some(row => row.targetId === child.frameId && row.type === "iframe"));
    childPage = await h.attach(child.frameId);
  }
  const call = h.start("find", { tabId: page.tabId, frameId: child.frameId,
    role: "button", name: "Missing child button", exact: true, timeoutMs: 1000 });
  await h.state(page, "busy");
  const childHosts = cross ? await h.evaluate(childPage,
    "document.querySelectorAll('[data-mie-overlay]').length")
    : await h.evaluate(page,
      "document.querySelector('iframe').contentDocument.querySelectorAll('[data-mie-overlay]').length");
  assert.equal(childHosts, 0);
  await h.shot(page, cross ? "oopif-top-level-activity" : "frame-top-level-activity");
  await h.finish(call); await h.state(page, "recent");
}

async function injectionFailure(h) {
  const page = await h.create("best-effort-injection");
  await h.state(page, "off", 4500);
  await h.evaluate(page, `(() => {
    const existing=window[Symbol.for('mie.visual-feedback')];
    existing?.host.remove();delete window[Symbol.for('mie.visual-feedback')];
    window.activitySavedAppend=document.documentElement.append;
    document.documentElement.append=()=>{throw new Error('Controlled decoration failure');};
    return true;})()`);
  try {
    const started = Date.now();
    const result = await h.tool("read_page", { tabId: page.tabId });
    assert.match(result.content, /Agent activity fixture/);
    assert.ok(Date.now() - started < 2000);
    const value = await h.snapshot(page, "best-effort-result");
    assert.equal(value.hosts, 0);
    h.evidence.push({ scope: "Real page append throws; not a stalled CDP transport" });
  } finally {
    await h.evaluate(page, `document.documentElement.append=window.activitySavedAppend;
      delete window.activitySavedAppend; true`);
  }
}

async function unmanaged(h) {
  const url = `${h.fixture.origin}/?id=not-managed`;
  const { targetId } = await h.native.send("Target.createTarget", { url, background: true });
  h.nativeTargets.add(targetId);
  const page = { ...await h.attach(targetId), url };
  await h.until(() => h.evaluate(page, "Boolean(document.getElementById('normal'))"), Boolean);
  const tabId = await h.native.evaluate(h.worker,
    `chrome.tabs.query({}).then(rows=>rows.find(row=>row.url===${JSON.stringify(url)})?.id)`);
  assert.equal(typeof tabId, "number"); page.tabId = tabId;
  const { root } = await h.native.send("DOM.getDocument", {}, page.sessionId);
  const { nodeId } = await h.native.send("DOM.querySelector", {
    nodeId: root.nodeId, selector: "#normal",
  }, page.sessionId);
  const { node } = await h.native.send("DOM.describeNode", { nodeId }, page.sessionId);
  const call = h.start("inspect_element", { tabId, backendNodeId: node.backendNodeId });
  const result = await call.promise;
  assert.equal(result.ok, false);
  assert.match(result.error, /managed|MIE|allow|permitted/i);
  await delay(200);
  const snapshot = await h.snapshot(page, "unmanaged-rejected-no-injection");
  assert.equal(snapshot.hosts, 0); assert.equal(snapshot.installed, false);
  await h.shot(page, "unmanaged-no-border");
}

async function closeActive(h) {
  const page = await h.create("close-active");
  const call = h.start("wait_for", { tabId: page.tabId, selector: "#ready",
    state: "visible", timeoutMs: 1500 });
  await h.state(page, "busy");
  await h.tool("tabs_close", { tabIds: [page.tabId] }); h.managed.delete(page.tabId);
  await call.promise;
  const targets = await h.native.send("Target.getTargets");
  assert.ok(!targets.targetInfos.some(row => row.targetId === page.targetId));
  const next = await h.create("after-close-new-tab");
  await h.state(next, "recent");
  await h.state(next, "off", 4500);
}

export const interactionCases = [
  { name: "pointer-focus-ax-isolation", run: interaction },
  { name: "same-frame-top-level", run: h => frame(h, false) },
  { name: "oopif-top-level", run: h => frame(h, true) },
  { name: "best-effort-injection-error", run: injectionFailure },
  { name: "unmanaged-inspect-no-overlay", run: unmanaged },
  { name: "close-active-tab-state", run: closeActive },
];
