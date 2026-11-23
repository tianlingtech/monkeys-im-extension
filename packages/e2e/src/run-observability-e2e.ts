#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";

import { cleanEnvironment, startEnvironment } from "./environment.js";
import { extractRef } from "./extract-ref.js";
import { startFixtureServer, type FixtureServer } from "./fixture-server.js";
import { SocketClient } from "./socket-client.js";

const TabSchema = z.object({ tabId: z.number().int().positive() });
const ContentSchema = z.object({ content: z.string().max(50_000) });
const SnapshotSchema = z.object({
  scope: z.string(),
  entries: z.array(z.record(z.string(), z.unknown())),
  dropped: z.number().int().nonnegative(),
  invalidEvents: z.number().int().nonnegative(),
  omitted: z.number().int().nonnegative(),
});
type Snapshot = z.infer<typeof SnapshotSchema>;
type Page = { client: SocketClient; tabId: number };
type Tool = "read_console_messages" | "read_network_requests";
const CONSOLE: Tool = "read_console_messages";
const NETWORK: Tool = "read_network_requests";

function report(scenario: string): void {
  process.stdout.write(`${JSON.stringify({ scenario, status: "PASS" })}\n`);
}

async function read(page: Page, tool: Tool, args = {}): Promise<Snapshot> {
  const result = await page.client.request(tool, { tabId: page.tabId, ...args });
  return SnapshotSchema.parse(JSON.parse(ContentSchema.parse(result).content));
}

async function click(page: Page, label: string): Promise<void> {
  const result = await page.client.request("read_page", { tabId: page.tabId });
  const ref = extractRef(ContentSchema.parse(result).content, "button", label);
  await page.client.request("computer", {
    tabId: page.tabId, action: "click", backendNodeId: ref,
  });
}

async function until(
  readValue: () => Promise<Snapshot>,
  ready: (value: Snapshot) => boolean,
): Promise<Snapshot> {
  const deadline = Date.now() + 10_000;
  let value: Snapshot;
  do {
    value = await readValue();
    if (ready(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new Error(`Observation condition timed out: ${JSON.stringify(value)}`);
}

async function verifyConsole(page: Page): Promise<void> {
  const snapshot = await until(() => read(page, CONSOLE), (value) =>
    value.entries.some((entry) => entry.level === "exception"),
  );
  assert.ok(snapshot.entries.some((entry) =>
    entry.text === "Observation Alpha 42 null",
  ));
  assert.ok(snapshot.entries.some((entry) => entry.level === "warning"));
  const errors = await read(page, CONSOLE, {
    onlyErrors: true, pattern: "OBSERVATION",
  });
  assert.ok(errors.entries.some((entry) => entry.level === "error"));
  assert.ok(errors.entries.some((entry) => entry.level === "exception"));
  assert.ok(errors.entries.every((entry) => ["error", "exception"].includes(
    z.string().parse(entry.level),
  )));
  const latest = await read(page, CONSOLE, { pattern: "Observation", limit: 1 });
  assert.equal(latest.entries.length, 1);
  assert.ok(latest.omitted > 0);
  assert.equal((await read(page, CONSOLE, { pattern: "[.*" })).entries.length, 0);
  report("console: values, warning, error, uncaught exception, filters, latest");
}

async function verifyNetwork(page: Page): Promise<void> {
  const snapshot = await until(() => read(page, NETWORK), (value) =>
    value.entries.some((entry) => entry.state === "failed"),
  );
  for (const [path, status] of [["/api/data", 200], ["/api/missing", 404]] as const) {
    assert.ok(snapshot.entries.some((entry) =>
      String(entry.url).endsWith(path) && entry.status === status,
    ));
  }
  assert.ok(snapshot.entries.some((entry) =>
    String(entry.url).endsWith("/api/redirect") && entry.status === 302
      && entry.state === "redirected",
  ));
  assert.ok(snapshot.entries.some((entry) =>
    entry.state === "failed" && typeof entry.errorText === "string",
  ));
  assert.ok(snapshot.entries.every((entry) =>
    !("headers" in entry) && !("postData" in entry) && !("body" in entry),
  ));
  assert.equal((await read(page, NETWORK, { urlPattern: "/API/" })).entries.length, 0);
  const filtered = await read(page, NETWORK, { urlPattern: "/api/data", limit: 1 });
  assert.equal(filtered.entries.length, 1);
  assert.equal(filtered.entries[0]?.status, 200);
  report("network: success, HTTP error, failure, redirect hops, URL filter");
}

async function verifyLifecycle(page: Page): Promise<void> {
  const second = TabSchema.parse(await page.client.request("tabs_create", {}));
  assert.equal((await read({ ...page, ...second }, CONSOLE)).entries.length, 0);
  assert.equal((await read({ ...page, ...second }, NETWORK)).entries.length, 0);
  await page.client.request("tabs_close", { tabIds: [second.tabId] });
  await assert.rejects(read({ ...page, ...second }, CONSOLE), /TAB_GONE/);
  await page.client.request("navigate", { tabId: page.tabId, url: "about:blank" });
  assert.ok((await read(page, CONSOLE, { pattern: "Observation" })).entries.length > 0);
  await read(page, CONSOLE, { pattern: "no-match", clear: true });
  assert.equal((await read(page, CONSOLE)).entries.length, 0);
  const retained = await read(page, NETWORK, { urlPattern: "/api/data" });
  assert.ok(retained.entries.length > 0);
  await read(page, NETWORK, { urlPattern: "no-match", clear: true });
  assert.equal((await read(page, NETWORK)).entries.length, 0);
  for (const tool of [CONSOLE, NETWORK]) {
    await assert.rejects(read(page, tool, { limit: 201 }), /TOOL_ERROR/);
  }
  report("lifecycle: tab isolation, TAB_GONE, navigation retention, full clear");
}

async function verifyBounds(page: Page, url: string): Promise<void> {
  await page.client.request("navigate", { tabId: page.tabId, url });
  await read(page, CONSOLE, { clear: true });
  await click(page, "Burst logs");
  const snapshot = await until(
    () => read(page, CONSOLE, { limit: 200, pattern: "burst-" }),
    (value) => value.entries.some((entry) =>
      String(entry.text).startsWith("burst-509:"),
    ),
  );
  assert.ok(snapshot.dropped >= 10);
  assert.equal(snapshot.entries.length + snapshot.omitted, 500);
  assert.ok(snapshot.entries.every((entry) =>
    z.string().parse(entry.text).length <= 1024
      && String(entry.text).endsWith("[truncated]"),
  ));
  assert.ok(snapshot.omitted > 300);
  const screenshot = await page.client.request("computer", {
    tabId: page.tabId, action: "screenshot",
  });
  const image = z.object({
    base64: z.string().min(1), mimeType: z.literal("image/png"),
  }).parse(screenshot);
  await writeFile(
    new URL("../artifacts/observability-screenshot.png", import.meta.url),
    Buffer.from(image.base64, "base64"),
  );
  await writeFile(new URL("../artifacts/observability-snapshot.json", import.meta.url),
    JSON.stringify(snapshot, null, 2));
  report("bounds: 500 records, field clipping, output budget, screenshot");
}

async function main(): Promise<void> {
  let client: SocketClient | undefined;
  let fixture: FixtureServer | undefined;
  let ownsEnvironment = false;
  try {
    await mkdir(new URL("../artifacts/", import.meta.url), { recursive: true });
    fixture = await startFixtureServer();
    const environment = await startEnvironment();
    ownsEnvironment = true;
    client = await SocketClient.connect(environment.socketPath);
    const { tabId } = TabSchema.parse(await client.request("tabs_create", {}));
    const page = { client, tabId };
    await read(page, CONSOLE);
    await read(page, NETWORK);
    const url = `http://127.0.0.1:${fixture.port}/observability-page.html`;
    await client.request("navigate", { tabId, url }, 10_000);
    await click(page, "Run observation");
    await verifyNetwork(page);
    await verifyConsole(page);
    await verifyLifecycle(page);
    await verifyBounds(page, url);
    await client.request("tabs_close", { tabIds: [tabId] });
    report("observability aggregate: socket only, no relay client");
  } finally {
    client?.close();
    try {
      if (ownsEnvironment) await cleanEnvironment();
    } finally {
      await fixture?.close();
    }
  }
}

main().catch((error: unknown) => {
  const detail = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`Observation E2E failed: ${detail}\n`);
  process.exitCode = 1;
});
