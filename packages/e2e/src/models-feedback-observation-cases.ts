import assert from "node:assert/strict";
import { z } from "zod";
import { exec } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";
import type { startModelsFeedbackFixture } from "./models-feedback-fixture.js";

type Fixture = Awaited<ReturnType<typeof startModelsFeedbackFixture>>;
const Entries = z.array(z.record(z.string(), z.unknown()));

async function negativeNetwork(h: Harness, fixture: Fixture) {
  await h.raw("read_network_requests", { clear: true });
  await exec(h, `window.modelsFetchCalls = [];
    const original = window.fetch;
    window.fetch = function(...args) {
      window.modelsFetchCalls.push(String(args[0]));
      return original.apply(this, args);
    }; return true;`);
  const serverBefore = fixture.audit().filter(row => row.path === "/api/probe");
  const observedFrom = Date.now();
  await h.click("Local action");
  await h.wait({ selector: "#status", state: "text", expected: "Local complete" });
  await h.raw("computer", { action: "wait", milliseconds: 350 });
  const negative = Entries.parse((await h.json("read_network_requests", {
    urlPattern: "/api/probe",
  })).entries);
  assert.deepEqual(negative, []);
  assert.deepEqual(await exec(h, "return window.modelsFetchCalls;"), []);
  assert.deepEqual(fixture.audit().filter(row => row.path === "/api/probe"),
    serverBefore);
  h.evidence.push({ negativeObservation: { from: observedFrom, to: Date.now(),
    scope: "Owned tab, captured requests and MAIN-world fetch, /api/probe" } });
  await h.click("Send probe");
  await h.wait({ selector: "#status", state: "text", expected: "Probe complete" });
  const positive = Entries.parse((await h.json("read_network_requests", {
    urlPattern: "/api/probe",
  })).entries);
  assert.ok(positive.some(row => row.url === `${h.origin}/api/probe`));
  assert.deepEqual(await exec(h, "return window.modelsFetchCalls;"), ["/api/probe"]);
  assert.equal(fixture.audit().filter(row => row.path === "/api/probe").length,
    serverBefore.length + 1);
  await h.screenshot("network-positive-control");
}

async function consolePageRetention(h: Harness) {
  await h.raw("read_console_messages", { clear: true });
  const message = "MODELS_PAGE_WARNING ObjectMultiplex orphaned stream";
  await exec(h, `console.warn(${JSON.stringify(message)}); return true;`);
  for (const excludeExtensions of [false, true]) {
    const entries = Entries.parse((await h.json("read_console_messages", {
      excludeExtensions, pattern: "MODELS_PAGE_WARNING",
    })).entries);
    assert.ok(entries.some(row => row.text === message));
  }
  const errors = Entries.parse((await h.json("read_console_messages", {
    onlyErrors: true, pattern: "MODELS_PAGE_WARNING",
  })).entries);
  assert.deepEqual(errors, []);
}

async function consoleSourceFilter(h: Harness) {
  await h.raw("read_console_messages", { clear: true });
  const message = "MODELS_SOURCE_WARNING same text";
  await exec(h, `console.warn(${JSON.stringify(message)});
    new Function(${JSON.stringify(`console.warn(${JSON.stringify(message)});
//# sourceURL=chrome-extension://models-fixture/source.js`)})(); return true;`);
  const args = { pattern: "MODELS_SOURCE_WARNING" };
  const before = Entries.parse((await h.json("read_console_messages", args)).entries);
  const source = (row: Record<string, unknown>) =>
    typeof row.url === "string" && row.url.startsWith("chrome-extension://");
  assert.ok(before.some(source), "Fixture must establish a source-tagged warning.");
  assert.ok(before.some(row => !source(row)), "Page control must be observed.");
  const after = Entries.parse((await h.json("read_console_messages", {
    ...args, excludeExtensions: true,
  })).entries);
  assert.deepEqual(after, before.filter(row => !source(row)));
  const defaults = Entries.parse((await h.json("read_console_messages", args)).entries);
  assert.deepEqual(defaults, before);
  await h.raw("read_console_messages", { ...args, excludeExtensions: true,
    clear: true });
  assert.deepEqual(Entries.parse((await h.json("read_console_messages", args))
    .entries), []);
  h.evidence.push({ fixtureKind: "Synthetic sourceURL, not an installed extension" });
}

export function modelsObservationCases(fixture: Fixture): readonly Case[] {
  return [
    { name: "network-negative-with-positive-control",
      run: h => negativeNetwork(h, fixture) },
    { name: "console-page-warning-retention", run: consolePageRetention },
    { name: "console-explicit-source-filter", run: consoleSourceFilter },
  ];
}
