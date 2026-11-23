import assert from "node:assert/strict";
import { z } from "zod";
import { binaryBody, binarySha256 } from "./example-needs-fixture.js";
import { withTab } from "./example-needs-helpers.js";
import { WaitResult, type Case, type Harness } from "./user-needs-harness.js";

const Entries = z.array(z.record(z.string(), z.unknown()));

async function initialObservation(h: Harness, tabId: number, url: string) {
  const logs = Entries.parse((await h.json("read_console_messages", { tabId }))
    .entries);
  for (const text of ["EXAMPLE_INITIAL_INLINE", "EXAMPLE_INITIAL_EXTERNAL"]) {
    assert.ok(logs.some(entry => entry.text === text), `Missing log ${text}.`);
  }
  const requests = Entries.parse((await h.json("read_network_requests", { tabId }))
    .entries);
  assert.ok(requests.some(entry => entry.url === url));
  assert.ok(requests.some(entry => entry.url === `${h.origin}/api/bootstrap`));
}

async function capture(h: Harness) {
  const url = `${h.origin}/?capture=create`;
  await withTab(h, { url, captureConsole: true, captureNetwork: true },
    async (tabId) => initialObservation(h, tabId, url));
  await withTab(h, {}, async (tabId) => {
    const next = `${h.origin}/?capture=navigate`;
    await h.raw("navigate", { tabId, url: next,
      captureConsole: true, captureNetwork: true });
    await initialObservation(h, tabId, next);
  });
  await withTab(h, {}, async (tabId) => {
    const logs = await h.json("read_console_messages", { tabId });
    assert.deepEqual(logs.entries, []);
    const requests = await h.json("read_network_requests", { tabId });
    assert.deepEqual(requests.entries, []);
  });
}

async function semantic(h: Harness) {
  await h.click("Schedule semantic replacement");
  const found = await h.wait({ role: "button", name: "Ready action",
    exact: true, state: "enabled" });
  assert.equal(found.actual.text, "Ready action");
  await h.wait({ query: "Ready action", state: "visible" });
  await h.wait({ role: "button", name: "Absent action", state: "attached",
    timeoutMs: 150 }, false);
  await assert.rejects(h.wait({ role: "button", selector: "button",
    state: "visible" }));
  await assert.rejects(h.wait({ query: "Ready", exact: true, state: "visible" }));
  await assert.rejects(h.wait({ role: "button", idleMs: 100, state: "visible" }));
  await h.screenshot("semantic-wait");
}

async function networkIdle(h: Harness) {
  await h.click("Schedule slow request");
  const started = Date.now();
  const value = WaitResult.parse(await h.json("wait_for", {
    state: "network_idle", idleMs: 300, timeoutMs: 4000,
  }));
  await h.raw("read_network_requests");
  await h.raw("read_page");
  assert.equal(value.matched, true);
  assert.ok(Date.now() - started >= 950);
  assert.equal(value.actual.inflight, 0);
  assert.ok(z.number().parse(value.actual.idleForMs) >= 300);
  await h.wait({ selector: "#network", state: "text",
    expected: "Request complete" });
  await h.click("Schedule slow request");
  const pending = await h.wait({ state: "network_idle", idleMs: 300,
    timeoutMs: 400 }, false);
  assert.ok(z.number().parse(pending.actual.inflight) > 0);
  await h.wait({ state: "network_idle", idleMs: 100 });
  await assert.rejects(h.wait({ state: "network_idle", selector: "body" }));
  await assert.rejects(h.wait({ state: "network_idle", idleMs: 99 }));
  await assert.rejects(h.wait({ state: "network_idle", idleMs: 5001 }));
}

async function staticSemantic(h: Harness) {
  await h.wait({ name: "Plain ready text", exact: true, state: "visible" });
  await h.wait({ role: "StaticText", name: "Plain ready text", exact: true,
    state: "visible" });
  const value = await h.wait({ role: "StaticText", name: "Plain ready text",
    exact: true, state: "text", expected: "Plain ready text" });
  assert.equal(value.actual.text, "Plain ready text");
  await h.wait({ name: "Plain ready text", exact: true, state: "text",
    expected: "Plain ready text" });
}

async function requestId(h: Harness, path: string): Promise<string> {
  const snapshot = await h.json("read_network_requests", { urlPattern: path });
  const entries = Entries.parse(snapshot.entries);
  const entry = entries.find(item => item.url === `${h.origin}${path}`
    && item.state === "finished");
  assert.ok(entry, `Missing finished request ${path}.`);
  return z.string().parse(entry.requestId);
}

async function binarySummary(h: Harness) {
  await h.raw("read_network_requests", {});
  await h.click("Fetch binary");
  await h.wait({ selector: "#network", state: "text", expected: "Binary bytes: 256" });
  const id = await requestId(h, "/api/binary");
  const input = { requestId: id, responseBodyFormat: "binary" };
  const body = (await h.json("read_network_request", input)).body;
  assert.deepEqual(z.object({ format: z.string(), byteLength: z.number(),
    sha256: z.string(), prefixHex: z.string(), prefixBytes: z.number(),
    truncated: z.boolean(), completeness: z.string() }).parse(body), {
    format: "binary", byteLength: 256, sha256: binarySha256,
    prefixHex: "", prefixBytes: 0, truncated: false,
    completeness: "chrome-response-body",
  });
  assert.equal("data" in z.record(z.string(), z.unknown()).parse(body), false);
  for (const prefixBytes of [1, 16, 256]) {
    const result = await h.json("read_network_request", { ...input, prefixBytes });
    const prefix = z.object({ prefixHex: z.string(), prefixBytes: z.number() })
      .parse(result.body);
    assert.equal(prefix.prefixHex, binaryBody.subarray(0, prefixBytes).toString("hex"));
    assert.equal(prefix.prefixBytes, prefixBytes);
  }
  await assert.rejects(h.raw("read_network_request", { ...input, prefixBytes: 257 }));
  await assert.rejects(h.raw("read_network_request", { ...input, includeBody: false }));
  await assert.rejects(h.raw("read_network_request", { requestId: id }));
  await h.raw("read_network_requests", { clear: true });
  await assert.rejects(h.raw("read_network_request", input));
}

async function binaryBounds(h: Harness) {
  await h.raw("read_network_requests", {});
  await h.click("Fetch large binary");
  await h.wait({ selector: "#network", state: "text",
    expected: "Large binary bytes: 2097152" });
  const id = await requestId(h, "/api/binary-large");
  await assert.rejects(h.raw("read_network_request", {
    requestId: id, responseBodyFormat: "binary",
  }), /1 MiB|limit|large/i);
}

export const observationCases: readonly Case[] = [
  { name: "initial-capture", run: capture },
  { name: "semantic-wait", run: semantic },
  { name: "semantic-static-text", run: staticSemantic },
  { name: "network-idle", run: networkIdle },
  { name: "binary-summary", run: binarySummary },
  { name: "binary-bounds", run: binaryBounds },
];
