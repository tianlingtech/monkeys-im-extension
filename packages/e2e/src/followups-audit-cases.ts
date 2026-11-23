import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { direct, refsFor } from "./example-needs-helpers.js";
import { FocusObserver } from "./focus-observer.js";
import type { Case, Harness } from "./user-needs-harness.js";

const Entry = z.object({ auditId: z.string(), tabId: z.number(),
  ownerSessionId: z.string().nullable(), closerSessionId: z.string().nullable(),
  source: z.enum(["mie", "unknown/external"]), requestedAt: z.number().nullable(),
  finishedAt: z.number().nullable(),
  result: z.enum(["requested", "succeeded", "failed"]).nullable(),
  closedAt: z.number().nullable(),
}).strict();
const Context = z.object({ tabs: z.array(z.object({ tabId: z.number(),
  ownerSessionId: z.string().nullable() })), closedTabs: z.array(Entry) });

async function context(h: Harness, args: Record<string, unknown> = {}) {
  return Context.parse(await direct(h, "tabs_context", {
    includeClosed: true, ...args,
  }));
}

async function record(h: Harness, id: number) {
  const deadline = Date.now() + 3000;
  do {
    const result = await context(h);
    const found = result.closedTabs.find(entry => entry.tabId === id);
    if (found?.closedAt !== null && found !== undefined) return found;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new Error(`No observed closed event for tab ${id}.`);
}

async function create(h: Harness, sessionId: string, url = "about:blank") {
  return z.number().parse((await direct(h, "tabs_create", {
    url, sessionId,
  })).tabId);
}

async function crossSession(h: Harness) {
  const owner = randomUUID();
  const closer = randomUUID();
  const id = await create(h, owner, `${h.origin}/?id=private-url-sentinel`);
  const before = Date.now();
  await direct(h, "tabs_close", { tabIds: [id], sessionId: closer });
  const entry = await record(h, id);
  assert.equal(entry.ownerSessionId, owner);
  assert.equal(entry.closerSessionId, closer);
  assert.equal(entry.source, "mie");
  assert.equal(entry.result, "succeeded");
  assert.ok(entry.requestedAt! >= before);
  assert.ok(entry.finishedAt! >= entry.requestedAt!);
  assert.ok(entry.closedAt! >= before);
  assert.doesNotMatch(JSON.stringify(entry), /private-url-sentinel|127\.0\.0\.1/);
  const ownerView = await context(h, { mineOnly: true, sessionId: owner });
  assert.ok(ownerView.closedTabs.some(item => item.tabId === id));
  const closerView = await context(h, { mineOnly: true, sessionId: closer });
  assert.ok(!closerView.closedTabs.some(item => item.tabId === id));
  const defaultView = await direct(h, "tabs_context");
  assert.equal("closedTabs" in defaultView, false);
  await assert.rejects(direct(h, "tabs_close", {
    tabIds: [id], sessionId: closer,
  }));
  const after = await context(h);
  const duplicates = after.closedTabs.filter(item => item.tabId === id);
  assert.equal(duplicates.filter(item => item.result === "succeeded").length, 1);
  const failed = duplicates.find(item => item.result === "failed");
  assert.ok(failed);
  assert.equal(failed.closedAt, null);
  assert.equal(failed.closerSessionId, closer);
}

async function popup(h: Harness) {
  const owner = randomUUID();
  const closer = randomUUID();
  const parent = await create(h, owner, h.origin);
  await h.wait({ tabId: parent, selector: "#popup", state: "visible" });
  const refs = await refsFor(h, { tabId: parent, role: "button",
    name: "Open owned popup", exact: true });
  assert.equal(refs.length, 1);
  await h.raw("computer", { tabId: parent, action: "click",
    backendNodeId: refs[0] });
  const deadline = Date.now() + 3000;
  let ids: number[] = [];
  do {
    ids = (await context(h, { mineOnly: true, sessionId: owner }))
      .tabs.map(tab => tab.tabId);
    if (ids.length === 2) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.equal(ids.length, 2);
  await direct(h, "tabs_close", { tabIds: ids, sessionId: closer });
  for (const id of ids) {
    const entry = await record(h, id);
    assert.equal(entry.ownerSessionId, owner);
    assert.equal(entry.closerSessionId, closer);
    assert.equal(entry.result, "succeeded");
  }
}

async function external(h: Harness, observer: FocusObserver) {
  const owner = randomUUID();
  const id = await create(h, owner);
  await observer.evaluate(`chrome.tabs.remove(${id}).then(() => true)`);
  const entry = await record(h, id);
  assert.equal(entry.source, "unknown/external");
  assert.equal(entry.ownerSessionId, owner);
  assert.equal(entry.closerSessionId, null);
  assert.equal(entry.requestedAt, null);
  assert.equal(entry.result, null);
  assert.equal(entry.finishedAt, null);
  assert.ok(entry.closedAt !== null);
}

async function capacity(h: Harness) {
  const owner = randomUUID();
  const ids: number[] = [];
  for (let index = 0; index < 102; index++) {
    const id = await create(h, owner);
    ids.push(id);
    await direct(h, "tabs_close", { tabIds: [id], sessionId: owner });
  }
  await record(h, ids.at(-1)!);
  const all = (await context(h)).closedTabs;
  assert.equal(all.length, 100);
  assert.equal(all[0]?.tabId, ids.at(-1));
  assert.equal(all.at(-1)?.tabId, ids[2]);
  assert.equal(new Set(all.map(entry => entry.auditId)).size, 100);
  assert.ok(all.every(entry => entry.ownerSessionId === owner));
}

async function batchCapacity(h: Harness) {
  const owner = randomUUID();
  const closer = randomUUID();
  const ids: number[] = [];
  for (let index = 0; index < 102; index++) ids.push(await create(h, owner));
  await direct(h, "tabs_close", { tabIds: ids, sessionId: closer });
  await record(h, ids.at(-1)!);
  const entries = (await context(h)).closedTabs;
  assert.equal(entries.length, 100);
  assert.ok(entries.every(entry => ids.includes(entry.tabId)
    && entry.ownerSessionId === owner && entry.closerSessionId === closer
    && entry.source === "mie" && entry.result === "succeeded"
    && entry.closedAt !== null));
  assert.equal(new Set(entries.map(entry => entry.tabId)).size, 100);
}

async function cdpClose(h: Harness, relay: FocusObserver) {
  const url = `${h.origin}/?id=cdp-close`;
  const before = (await context(h)).tabs.map(tab => tab.tabId);
  try {
    const created = await relay.send("Target.createTarget", { url });
    const id = (await context(h)).tabs.find(tab => !before.includes(tab.tabId))?.tabId;
    assert.ok(id);
    await relay.send("Target.closeTarget", {
      targetId: z.string().parse(created.targetId),
    });
    const entry = await record(h, id);
    assert.equal(entry.source, "mie");
    assert.equal(entry.closerSessionId, null);
    assert.equal(entry.result, "succeeded");
    assert.ok(entry.requestedAt !== null && entry.finishedAt !== null);
  } finally { await relay.prepare(); }
}

export async function auditReload(h: Harness, observer: FocusObserver) {
  assert.ok((await context(h)).closedTabs.length > 0);
  await observer.evaluate(`(() => {
    setTimeout(() => chrome.runtime.reload(), 100); return true;
  })()`);
  await new Promise(resolve => setTimeout(resolve, 2000));
  const deadline = Date.now() + 8000;
  let last: unknown;
  do {
    try {
      const value = await context(h);
      assert.deepEqual(value.closedTabs, []);
      return;
    } catch (error) {
      last = error;
      if (!/NOT_SENT|LINK_LOST|ECONNRESET|ENOENT|ECONNREFUSED/.test(String(error))) {
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error("Bridge did not recover after extension reload.", { cause: last });
}

export function followupsAuditCases(observer: FocusObserver): readonly Case[] {
  return [
    { name: "audit-cross-session-filter-privacy", run: crossSession },
    { name: "audit-popup-batch", run: popup },
    { name: "audit-external-close", run: h => external(h, observer) },
    { name: "audit-capacity", run: capacity },
    { name: "audit-single-batch-over-capacity", run: batchCapacity },
    { name: "audit-cdp-close", run: h => cdpClose(h, observer) },
  ];
}
