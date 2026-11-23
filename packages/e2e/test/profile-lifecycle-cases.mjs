import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { delay } from "./profile-lifecycle-helpers.mjs";

async function lastTab(h) {
  const owner = randomUUID(), closer = randomUUID();
  const id = await h.sole(owner);
  const before = await h.hello("before-last-close");
  await h.detach();
  const result = await h.tool("tabs_close", { tabIds: [id], sessionId: closer });
  assert.deepEqual(result.closedTabIds, [id]);
  for (const wait of [250, 1000]) {
    await delay(wait);
    assert.deepEqual((await h.hello("after-last-close-no-native-observer")).profile, before.profile);
  }
  const blank = await h.protectedBlank([id]);
  await h.audit([id], owner, closer);
  const url = "data:text/html," + encodeURIComponent("<h1>Profile operation works</h1>");
  const next = await h.tool("tabs_create", { url, sessionId: owner });
  const page = await h.tool("get_page_text", { tabId: next.tabId });
  assert.match(page.content, /Profile operation works/);
  await h.tool("tabs_close", { tabIds: [next.tabId], sessionId: closer });
  assert.equal((await h.protectedBlank([id, next.tabId])).id, blank.id);
}

async function existingUnmanaged(h) {
  const owner = randomUUID();
  const id = await h.sole(owner);
  const unowned = await h.evaluate("chrome.tabs.create({url:'about:blank',active:false}).then(tab=>tab.id)");
  const ready = await h.evaluate(`(async () => {
    const deadline=Date.now()+2000;
    while(Date.now()<deadline) {
      const tab=await chrome.tabs.get(${unowned});
      if(tab.url==='about:blank' && tab.status==='complete') return true;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    return false;
  })()`);
  assert.equal(ready, true);
  const before = await h.inventory("unmanaged-control-before");
  assert.equal(before.tabs.find(tab => tab.id === unowned).owner, null);
  await h.tool("tabs_close", { tabIds: [id], sessionId: owner });
  const after = await h.inventory("unmanaged-control-after");
  assert.deepEqual(after.tabs, before.tabs.filter(tab => tab.id === unowned));
  assert.deepEqual((await h.tool("tabs_context")).tabs, []);
  await h.hello("unmanaged-preserved-online");
}

async function mineOnly(h) {
  const a = randomUUID(), b = randomUUID();
  const first = await h.sole(a); const second = await h.create(b);
  assert.deepEqual((await h.tool("tabs_close", { mineOnly: true, sessionId: a })).closedTabIds, [first]);
  assert.deepEqual((await h.inventory("mineonly-other-owner-remains")).tabs.map(tab => tab.id), [second]);
  const context = await h.tool("tabs_context", { mineOnly: true, sessionId: b });
  assert.deepEqual(context.tabs.map(tab => tab.tabId), [second]);
  const ignored = await h.tool("tabs_close", { mineOnly: true, sessionId: a, tabIds: [second] });
  assert.deepEqual(ignored.closedTabIds, []);
  await h.detach();
  assert.deepEqual((await h.tool("tabs_close", { mineOnly: true, sessionId: b })).closedTabIds, [second]);
  await h.hello("mineonly-final-online");
  await h.protectedBlank([first, second]);
  await h.audit([first], a, a); await h.audit([second], b, b);
}

async function empty(h) {
  const owner = randomUUID(); const id = await h.sole(owner);
  const before = await h.inventory("empty-before");
  assert.deepEqual((await h.tool("tabs_close", { mineOnly: true,
    sessionId: randomUUID() })).closedTabIds, []);
  await assert.rejects(h.tool("tabs_close", { tabIds: [] }));
  assert.deepEqual(await h.inventory("empty-after"), before);
  assert.equal((await h.tool("tabs_context")).tabs[0].tabId, id);
}

async function multiWindow(h, closeAll) {
  const owner = randomUUID(); const first = await h.sole(owner);
  const second = await h.create(owner); await h.moveToNewWindow(second);
  const before = await h.inventory("multi-window-before");
  assert.equal(before.windows.length, 2); assert.equal(before.tabs.length, 2);
  assert.deepEqual((await h.tool("tabs_context")).tabs.map(tab => tab.tabId).sort(),
    [first, second].sort());
  const ids = closeAll ? [first, second] : [first];
  await h.detach();
  assert.deepEqual((await h.tool("tabs_close", { tabIds: ids, sessionId: owner })).closedTabIds, ids);
  await h.hello("multi-window-after-close-online");
  if (closeAll) await h.protectedBlank(ids);
  else {
    const after = await h.inventory("multi-window-other-window-remains");
    assert.deepEqual(after.tabs.map(tab => tab.id), [second]);
    assert.equal(after.windows.length, 1);
  }
  await h.audit(ids, owner, owner);
}

async function concurrent(h) {
  const owner = randomUUID(); const first = await h.sole(owner);
  const second = await h.create(owner);
  await h.evaluate(`(() => {
    const gate={created:[],listener:tab=>gate.created.push(tab.id)};
    globalThis.profileCloseProbe=gate;chrome.tabs.onCreated.addListener(gate.listener);
    return true;
  })()`);
  try {
    const results = await Promise.all([first, second].map(id =>
      h.tool("tabs_close", { tabIds: [id], sessionId: owner })));
    assert.deepEqual(results.map(result => result.closedTabIds), [[first], [second]]);
    const blank = await h.protectedBlank([first, second]);
    assert.deepEqual(await h.evaluate("profileCloseProbe.created"), [blank.id]);
    await h.audit([first, second], owner, owner);
  } finally {
    await h.evaluate(`chrome.tabs.onCreated.removeListener(profileCloseProbe.listener);
      delete globalThis.profileCloseProbe; true`);
  }
}

async function preserveFailure(h) {
  const owner = randomUUID(); const id = await h.sole(owner);
  const before = await h.inventory("preserve-failure-before");
  await h.evaluate(`(() => {
    const gate={create:chrome.tabs.create,remove:chrome.tabs.remove,creates:[],removes:[]};
    globalThis.profileCloseFailure=gate;
    chrome.tabs.create=function(args){gate.creates.push(args);
      return Promise.reject(new Error('Controlled preserve creation rejection'));};
    chrome.tabs.remove=function(...args){gate.removes.push(args);
      return gate.remove.apply(chrome.tabs,args);}; return true;
  })()`);
  try {
    await assert.rejects(h.tool("tabs_close", { tabIds: [id], sessionId: owner }),
      /Controlled preserve creation rejection/);
    const calls = await h.evaluate("({creates:profileCloseFailure.creates,removes:profileCloseFailure.removes})");
    assert.equal(calls.creates.length, 1); assert.deepEqual(calls.removes, []);
    assert.deepEqual(await h.inventory("preserve-failure-after"), before);
    const closed = (await h.tool("tabs_context", { includeClosed: true })).closedTabs;
    const record = closed.find(row => row.tabId === id && row.result === "failed");
    assert.ok(record); assert.equal(record.closedAt, null);
    h.events.push({ phase: "controlled-api-rejection", calls, record,
      scope: "Dedicated Chrome API rejection; real tabs/remove observed, no fake success" });
  } finally {
    await h.evaluate(`chrome.tabs.create=profileCloseFailure.create;
      chrome.tabs.remove=profileCloseFailure.remove;
      delete globalThis.profileCloseFailure; true`);
  }
}

export const profileLifecycleCases = [
  { name: "last-all-tab-detached-and-reuse", run: lastTab },
  { name: "existing-nonmanaged-no-extra-blank", run: existingUnmanaged },
  { name: "mineonly-and-final-owner", run: mineOnly },
  { name: "empty-selection-no-side-effects", run: empty },
  { name: "multi-window-not-last", run: h => multiWindow(h, false) },
  { name: "multi-window-close-all", run: h => multiWindow(h, true) },
  { name: "concurrent-close-one-protection", run: concurrent },
  { name: "preserve-failure-prevents-remove", run: preserveFailure },
];
