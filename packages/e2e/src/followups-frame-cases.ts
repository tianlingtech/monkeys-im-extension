import assert from "node:assert/strict";
import { exec, withTab } from "./example-needs-helpers.js";
import type { startFollowupsFixture } from "./followups-fixture.js";
import { Harness, type Case } from "./user-needs-harness.js";

type Fixture = Awaited<ReturnType<typeof startFollowupsFixture>>;

async function frame(h: Harness, fixture: Fixture, nested: boolean,
  navigate: boolean) {
  const id = `frame-${nested ? "nested" : "single"}-${navigate ? "nav" : "remove"}`;
  await exec(h, `(() => {
    const parent = document.createElement('iframe');
    parent.id = 'held-frame'; document.body.append(parent);
    let target = parent;
    if (${nested}) {
      target = parent.contentDocument.createElement('iframe');
      parent.contentDocument.body.append(target);
    }
    target.contentWindow.source = new target.contentWindow.EventSource(
      '/sse?id=${id}');
    return true;
  })()`);
  const deadline = Date.now() + 2000;
  while (!fixture.pending(id) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(fixture.pending(id));
  await h.wait({ state: "network_idle", idleMs: 200, timeoutMs: 400 }, false);
  await exec(h, navigate
    ? "document.querySelector('#held-frame').src = '/popup'"
    : "document.querySelector('#held-frame').remove()");
  await h.wait({ state: "network_idle", idleMs: 200, timeoutMs: 2000 });
  assert.equal(fixture.pending(id), false);
}

export function followupsFrameCases(fixture: Fixture): readonly Case[] {
  return [[false, false], [true, false], [true, true]].map(([nested, navigate]) => ({
    name: `network-frame-${nested ? "nested" : "single"}`
      + `-${navigate ? "navigate" : "remove"}`,
    run: h => withTab(h, { url: h.origin, captureNetwork: true }, async tabId => {
      const isolated = new Harness(h.client, tabId, tabId, h.origin, h.otherOrigin,
        h.directory, h.chromePid);
      try { await frame(isolated, fixture, nested!, navigate!); }
      finally { h.evidence.push(...isolated.evidence); }
    }),
  }));
}
