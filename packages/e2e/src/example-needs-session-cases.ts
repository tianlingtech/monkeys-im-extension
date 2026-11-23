import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { direct, refsFor } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";

const Tabs = z.object({ tabs: z.array(z.object({
  tabId: z.number(), ownerSessionId: z.string().nullable(), url: z.string(),
})) });

async function sessionOwnership(h: Harness) {
  const owner = randomUUID();
  const stranger = randomUUID();
  const ids: number[] = [];
  try {
    for (const sessionId of [owner, stranger, undefined]) {
      const result = await direct(h, "tabs_create", {
        url: h.origin, ...(sessionId === undefined ? {} : { sessionId }),
      });
      ids.push(z.number().parse(result.tabId));
      assert.equal(result.ownerSessionId, sessionId ?? null);
    }
    const mine = Tabs.parse(await direct(h, "tabs_context", {
      mineOnly: true, sessionId: owner,
    }));
    assert.deepEqual(mine.tabs.map(tab => tab.tabId), [ids[0]]);
    await openPopup(h, ids[0]!, owner, ids);
    const closed = await direct(h, "tabs_close", { mineOnly: true,
      sessionId: owner, tabIds: ids });
    assert.deepEqual(z.array(z.number()).parse(closed.closedTabIds).sort(),
      [ids[0]!, ids[3]!].sort());
    const remaining = Tabs.parse(await direct(h, "tabs_context"));
    assert.ok(remaining.tabs.some(tab => tab.tabId === ids[1]
      && tab.ownerSessionId === stranger));
    assert.ok(remaining.tabs.some(tab => tab.tabId === ids[2]
      && tab.ownerSessionId === null));
    assert.ok(!remaining.tabs.some(tab => [ids[0], ids[3]].includes(tab.tabId)));
    await assert.rejects(direct(h, "tabs_close", { mineOnly: true }));
    await assert.rejects(direct(h, "tabs_context", { mineOnly: true }));
  } finally {
    const remaining = Tabs.parse(await direct(h, "tabs_context"));
    const own = remaining.tabs.filter(tab => ids.includes(tab.tabId)
      || tab.ownerSessionId === owner).map(tab => tab.tabId);
    if (own.length > 0) await direct(h, "tabs_close", { tabIds: own });
  }
}

async function openPopup(h: Harness, tabId: number, owner: string, ids: number[]) {
  await h.wait({ tabId, selector: "#popup", state: "visible" });
  const ref = (await refsFor(h, { tabId, role: "button",
    name: "Open owned popup", exact: true }))[0];
  assert.ok(ref);
  await h.raw("computer", { tabId, action: "click", backendNodeId: ref });
  const deadline = Date.now() + 5000;
  do {
    const mine = Tabs.parse(await direct(h, "tabs_context", {
      mineOnly: true, sessionId: owner,
    }));
    const popup = mine.tabs.find(tab => tab.tabId !== tabId);
    if (popup) {
      assert.equal(popup.ownerSessionId, owner);
      ids.push(popup.tabId);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.fail("Owned popup did not inherit its creator session.");
}

async function findScoped(h: Harness) {
  const within = (await refsFor(h, { role: "group", name: "Repeated rows",
    exact: true }))[0];
  assert.ok(within);
  const filter = { role: "button", name: "Choose", exact: true, within };
  assert.equal((await refsFor(h, filter)).length, 20);
  const last = await refsFor(h, { ...filter, nth: 23 });
  assert.equal(last.length, 1);
  await h.raw("computer", { action: "click", backendNodeId: last[0] });
  await h.wait({ selector: "#selection", state: "text", expected: "Selected 24" });
  const near = await refsFor(h, { ...filter, near: "mArKeR 24", nth: 0 });
  assert.deepEqual(near, last);
  const first = await refsFor(h, { ...filter, nth: 0 });
  assert.deepEqual(await refsFor(h, {
    ...filter, near: "Repeated rows", nth: 0,
  }), first);
  assert.equal((await refsFor(h, { ...filter, nth: 24 })).length, 0);
  assert.equal((await refsFor(h, { ...filter, near: "Missing anchor" })).length, 0);
  assert.equal((await refsFor(h, { role: "group", name: "Repeated rows",
    within, exact: true })).length, 0);
  await assert.rejects(h.raw("find", { ...filter, nth: -1 }));
  await h.screenshot("find-last-row");
  await h.reset();
  await assert.rejects(h.raw("find", filter));
}

export const sessionCases: readonly Case[] = [
  { name: "session-ownership-popup", run: sessionOwnership },
  { name: "find-within-nth-near", run: findScoped },
];
