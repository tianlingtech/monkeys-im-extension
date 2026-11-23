import assert from "node:assert/strict";
import { z } from "zod";
import { exec } from "./example-needs-helpers.js";
import { diagnosticCdp, mieExtensionId } from "./browser-failure-observer.js";
import type { EnvironmentState } from "./environment.js";
import { TestInfrastructureUnavailable } from "./followups-outcome.js";
import type { Case, Harness } from "./user-needs-harness.js";
import { records, startRequest, untilRecord, type NetworkFixture }
  from "./network-feedback-helpers.js";

async function stateFixture(h: Harness, fixture: NetworkFixture) {
  await startRequest(h, "/hold?id=state-pending");
  await startRequest(h, "/redirect?id=state-redirect");
  fixture.release("state-redirect", "/hold?id=state-hop");
  await untilRecord(h, row => row.url.endsWith("id=state-hop")
    && row.state === "pending");
  fixture.release("state-hop");
  await exec(h, `window.networkFixture.start('/done?id=state-finished');
    window.networkFixture.start('/fail?id=state-failed'); return true;`);
  await untilRecord(h, row => row.url.endsWith("id=state-hop")
    && row.state === "finished");
  await untilRecord(h, row => row.url.endsWith("id=state-finished")
    && row.state === "finished");
  await untilRecord(h, row => row.url.endsWith("id=state-failed")
    && row.state === "failed");
}

async function states(h: Harness, fixture: NetworkFixture) {
  await stateFixture(h, fixture);
  const all = await records(h, { urlPattern: "id=state-" });
  const available = ["pending", "redirected", "finished", "failed"];
  assert.deepEqual([...new Set(all.entries.map(row => row.state))].sort(),
    [...available].sort());
  for (const selected of [...available.map(value => [value]),
    ["pending", "failed"], available]) {
    const filtered = await records(h, { states: selected, urlPattern: "id=state-" });
    assert.deepEqual(filtered.entries, all.entries.filter(row =>
      selected.includes(row.state)));
  }
  const limit = await records(h, { states: ["failed"], limit: 1 });
  assert.equal(limit.entries.length, 1);
  assert.equal(limit.entries[0]!.state, "failed");
  assert.deepEqual((await records(h, { excludeExtensions: false,
    excludeDataUrls: false, urlPattern: "id=state-" })).entries, all.entries);
  await h.screenshot("network-state-filters");
}

async function schemes(h: Harness) {
  await exec(h, `window.networkFixture.start('data:text/plain,' + 'x'.repeat(8000));
    window.networkFixture.start('chrome-extension://${mieExtensionId}/options.html');
    window.networkFixture.start('/done?id=http-same&source=chrome-extension://same/data:');
    return true;`);
  await untilRecord(h, row => row.url.includes("id=http-same")
    && row.state === "finished");
  const deadline = Date.now() + 2000;
  let all = await records(h);
  while (all.entries.some(row => row.state === "pending") && Date.now() < deadline) {
    all = await records(h);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const data = all.entries.filter(row => /^data:/i.test(row.url));
  const extension = all.entries.filter(row => /^chrome-extension:/i.test(row.url));
  if (!data.length || !extension.length) {
    throw new TestInfrastructureUnavailable(
      "Browser did not expose both real data and extension-scheme requests.");
  }
  assert.ok(data.every(row => row.url.length <= 1024));
  for (const flags of [{ excludeDataUrls: true }, { excludeExtensions: true },
    { excludeDataUrls: true, excludeExtensions: true }]) {
    const result = await records(h, flags);
    const expected = all.entries.filter(row =>
      !(flags.excludeDataUrls && /^data:/i.test(row.url)) &&
      !(flags.excludeExtensions && /^chrome-extension:/i.test(row.url)));
    assert.deepEqual(result.entries, expected);
    assert.ok(result.entries.some(row => row.url.includes("id=http-same")));
  }
  const compact = await records(h, { excludeDataUrls: true });
  assert.ok(JSON.stringify(compact).length < JSON.stringify(all).length - 500);
  h.evidence.push({ outputLengths: { default: JSON.stringify(all).length,
    excludeDataUrls: JSON.stringify(compact).length } });
  const combined = await records(h, { excludeExtensions: true,
    excludeDataUrls: true, states: ["finished"], urlPattern: "id=http-same" });
  assert.equal(combined.entries.length, 1);
}

async function clearAll(h: Harness) {
  await exec(h, `window.networkFixture.start('/done?id=clear-a');
    window.networkFixture.start('/fail?id=clear-b'); return true;`);
  await untilRecord(h, row => row.url.endsWith("id=clear-a") && row.state === "finished");
  await untilRecord(h, row => row.url.endsWith("id=clear-b") && row.state === "failed");
  const selected = await records(h, { urlPattern: "id=clear-a", states: ["finished"],
    excludeExtensions: true, excludeDataUrls: true, clear: true, limit: 1 });
  assert.equal(selected.entries.length, 1);
  assert.deepEqual((await records(h)).entries, []);
}

async function invalid(h: Harness) {
  for (const args of [{ states: [] }, { states: ["unknown"] },
    { states: Array(5).fill("pending") }, { states: "pending" },
    { excludeExtensions: "true" }, { excludeDataUrls: 1 }]) {
    await assert.rejects(h.raw("read_network_requests", args));
  }
  assert.equal((await records(h, { states: ["pending", "redirected",
    "finished", "failed"] })).entries.length, (await records(h)).entries.length);
}

async function childSession(h: Harness, state: EnvironmentState) {
  await records(h, { includeSubSessions: true });
  const url = h.origin.replace("127.0.0.1", "localhost") + "/frame";
  await exec(h, `await new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    const timer = setTimeout(() => reject(new Error('Child load timeout')), 3000);
    frame.onload = () => { clearTimeout(timer); resolve(true); };
    frame.src = ${JSON.stringify(url)}; document.body.append(frame);
  }); return true;`);
  const native = await diagnosticCdp(state);
  try {
    const targets = z.array(z.object({ targetId: z.string(), type: z.string(),
      url: z.string() })).parse((await native.send("Target.getTargets")).targetInfos);
    const child = targets.find(row => row.type === "iframe" && row.url === url);
    assert.ok(child, "Real OOPIF target must exist.");
    const session = z.string().parse((await native.send("Target.attachToTarget", {
      targetId: child.targetId, flatten: true,
    })).sessionId);
    await native.send("Runtime.enable", {}, session);
    await native.evaluate(session, `networkFixture.start('/hold?id=child-pending');
      networkFixture.start('/fail?id=child-failed'); true;`);
  } finally { native.close(); }
  await untilRecord(h, row => row.url.includes("id=child-failed")
    && row.state === "failed", { includeSubSessions: true });
  const main = await records(h, { urlPattern: "id=child-" });
  assert.deepEqual(main.entries, []);
  const children = await records(h, { includeSubSessions: true,
    states: ["pending", "failed"], excludeExtensions: true, excludeDataUrls: true,
    urlPattern: "id=child-" });
  assert.equal(children.entries.length, 2);
  assert.ok(children.entries.every(row => row.source?.targetType === "iframe"));
  await records(h, { includeSubSessions: true, states: ["failed"], clear: true });
  assert.deepEqual((await records(h, { includeSubSessions: true })).entries, []);
  await h.screenshot("network-child-session");
}

export function networkFilterCases(fixture: NetworkFixture,
  state: EnvironmentState): readonly Case[] {
  return [
    { name: "filter-states-or-default-limit", run: h => states(h, fixture) },
    { name: "filter-schemes-and-combination", run: schemes },
    { name: "filter-clear-removes-all", run: clearAll },
    { name: "filter-invalid-inputs", run: invalid },
    { name: "filter-oopif-child-boundary", run: h => childSession(h, state) },
  ];
}
