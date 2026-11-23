import assert from "node:assert/strict";
import { z } from "zod";
import { exec, withTab } from "./example-needs-helpers.js";
import type { startFollowupsFixture } from "./followups-fixture.js";
import { Harness, type Case } from "./user-needs-harness.js";

type Fixture = Awaited<ReturnType<typeof startFollowupsFixture>>;
const idle = { state: "network_idle", idleMs: 200, timeoutMs: 500 };

async function start(h: Harness, fixture: Fixture, kind: string, id: string) {
  await exec(h, `window.startFixture(${JSON.stringify(kind)}, ${JSON.stringify(id)})`);
  const deadline = Date.now() + 2000;
  while (!fixture.pending(id) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(fixture.pending(id), `Fixture request not received: ${id}.`);
}

async function stream(h: Harness, fixture: Fixture, kind: string, type: string) {
  await h.raw("navigate", { url: h.origin, captureNetwork: true });
  try {
    await start(h, fixture, kind, `${kind}-held`);
    const blocked = await h.wait(idle, false);
    assert.ok(z.number().parse(blocked.actual.inflight) >= 1);
    const excluded = type === "Fetch"
      ? { excludeUrlPatterns: [`/${kind}?id=`] }
      : { excludeResourceTypes: [type] };
    const started = Date.now();
    await h.wait({ ...idle, ...excluded });
    assert.ok(Date.now() - started >= 200);
    await start(h, fixture, "api", `${kind}-ordinary`);
    await h.wait({ ...idle, ...excluded }, false);
    const released = Date.now();
    fixture.release(`${kind}-ordinary`);
    await h.wait({ ...idle, ...excluded, timeoutMs: 2000 });
    assert.ok(Date.now() - released >= 200);
    await h.wait(idle, false);
    await h.raw("read_network_requests");
  } finally {
    await h.reset();
    h.evidence.push({ fixtureAudit: fixture.audit() });
  }
}

async function rules(h: Harness, fixture: Fixture) {
  await h.raw("navigate", { url: h.origin, captureNetwork: true });
  try {
    await start(h, fixture, "stream", "rules-stream");
    for (const pattern of ["/STREAM", "/str*", "^/stream", "/unrelated"]) {
      await h.wait({ ...idle, excludeUrlPatterns: [pattern] }, false);
    }
    await start(h, fixture, "sse", "rules-sse");
    await h.wait({ ...idle, excludeResourceTypes: ["EventSource"],
      excludeUrlPatterns: ["/stream"] });
    await Promise.all([
      h.wait({ ...idle, excludeUrlPatterns: ["/stream", "/sse"] }),
      h.wait(idle, false),
    ]);
    await withTab(h, { url: h.origin, captureNetwork: true }, async tabId => {
      await h.wait({ ...idle, tabId, timeoutMs: 2000 });
    });
    await h.screenshot("network-exclusions");
  } finally { await h.reset(); }
}

async function invalid(h: Harness) {
  for (const args of [
    { excludeResourceTypes: ["fetch-stream"] },
    { excludeResourceTypes: ["fetch"] },
    { excludeResourceTypes: Array(21).fill("Fetch") },
    { excludeUrlPatterns: [""] },
    { excludeUrlPatterns: ["a".repeat(1001)] },
    { excludeUrlPatterns: Array(21).fill("a") },
  ]) await assert.rejects(h.json("wait_for", { ...idle, ...args }));
  for (const args of [{ excludeResourceTypes: ["Fetch"] },
    { excludeUrlPatterns: ["/stream"] }]) {
    await assert.rejects(h.json("wait_for", {
      state: "visible", selector: "body", ...args,
    }));
  }
  await h.wait({ ...idle, excludeResourceTypes: [], excludeUrlPatterns: [] });
}

async function navigation(h: Harness, fixture: Fixture) {
  await h.raw("navigate", { url: h.origin, captureNetwork: true });
  await start(h, fixture, "sse", "navigation-sse");
  await h.wait(idle, false);
  await h.reset();
  await h.wait({ ...idle, timeoutMs: 2000 });
  assert.equal(fixture.pending("navigation-sse"), false);
}

function fresh(test: Case): Case {
  return { name: test.name, run: h => withTab(h, { url: h.origin,
    captureNetwork: true }, async tabId => {
    const isolated = new Harness(h.client, tabId, tabId, h.origin, h.otherOrigin,
      h.directory, h.chromePid);
    try { await test.run(isolated); }
    finally { h.evidence.push(...isolated.evidence); }
  }) };
}

export function followupsNetworkCases(fixture: Fixture): readonly Case[] {
  const cases: Case[] = [
    ...[["sse", "EventSource"], ["media", "Media"], ["stream", "Fetch"]]
      .map(([kind, type]) => ({ name: `network-exclude-${kind}`,
        run: (h: Harness) => stream(h, fixture, kind!, type!) })),
    { name: "network-rules-concurrency-tab-isolation",
      run: h => rules(h, fixture) },
    { name: "network-invalid-inputs", run: invalid },
    { name: "network-navigation-cancels", run: h => navigation(h, fixture) },
  ];
  return cases.map(fresh);
}
