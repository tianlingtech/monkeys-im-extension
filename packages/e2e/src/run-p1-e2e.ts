#!/usr/bin/env node

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

import { z } from "zod";

import { cleanEnvironment, startEnvironment } from "./environment.js";
import { extractRef } from "./extract-ref.js";
import { SocketClient } from "./socket-client.js";

const TabSchema = z.object({ tabId: z.number().int().positive() });
const ContentSchema = z.object({ content: z.string() });
type Page = { client: SocketClient; tabId: number };

function report(scenario: string): void {
  process.stdout.write(`${JSON.stringify({ scenario, status: "PASS" })}\n`);
}

async function content(page: Page, tool: string, args = {}): Promise<string> {
  const result = await page.client.request(tool, { tabId: page.tabId, ...args });
  return ContentSchema.parse(result).content;
}

async function navigate(page: Page, fixture: string): Promise<void> {
  const fixturePath = fileURLToPath(new URL(`../fixtures/${fixture}`, import.meta.url));
  await page.client.request("navigate", {
    tabId: page.tabId, url: pathToFileURL(fixturePath).href, waitUntil: "load",
  });
}

async function verifyArticle(page: Page): Promise<void> {
  await navigate(page, "article-page.html");
  const full = await content(page, "get_page_text");
  assert.match(full, /^Title: P1 Article\nURL: file:.*\nSource: article\n\n/);
  assert.match(full, /Article body sentinel/);
  assert.match(full, /Paragraph 20/);
  assert.doesNotMatch(full, /noise sentinel/);
  assert.ok(full.length > 1000);
  assert.doesNotMatch(full.split("\n\n")[1]!, /\s{2}/);
  const truncated = await content(page, "get_page_text", { maxChars: 1000 });
  assert.ok(truncated.length <= 1000);
  assert.match(truncated, /^Title: P1 Article\nURL: file:.*\nSource: article\n\n/);
  assert.match(truncated, /\[Truncated: output exceeded maxChars\.\]$/);
  assert.doesNotMatch(truncated, /Paragraph 20/);
  report("get_page_text: body priority, cleanup, whitespace, truncation");
}

async function verifyFind(page: Page): Promise<void> {
  const before = await content(page, "get_page_text");
  assert.match(before, /Source: body\n/);
  assert.match(before, /Count 0/);
  const found = await content(page, "find", { query: "increment" });
  const match = found.match(/^\[ref_(\d+)\] button "Increment"$/);
  assert.ok(match, `Unexpected Increment matches: ${found}`);
  await page.client.request("computer", {
    tabId: page.tabId, action: "click", backendNodeId: Number(match[1]),
  });
  assert.match(await content(page, "get_page_text"), /Count 1/);
  assert.equal(await content(page, "find", { query: "missing-sentinel" }),
    'No elements matched "missing-sentinel".');
  const items = (await content(page, "find", { query: "item" })).split("\n");
  assert.equal(items.length, 21);
  for (const [index, line] of items.slice(0, 20).entries()) {
    assert.match(line, new RegExp(`^\\[ref_\\d+\\] link "Item ${index + 1}"$`));
  }
  assert.equal(items[20], "More than 20 matches; narrow the query.");
  report("find: clickable ref, zero matches, 20 results in document order");
}

async function setValue(page: Page, backendNodeId: number, value: unknown) {
  return await content(page, "form_input", { backendNodeId, value });
}

async function verifyValues(page: Page, tree: string): Promise<void> {
  const textRef = extractRef(tree, "textbox", "Controlled text");
  const selectRef = extractRef(tree, "combobox", "Choice");
  const before = await content(page, "get_page_text");
  assert.match(before, /Text: empty/);
  assert.match(before, /Select: a/);
  assert.equal(await content(page, "find", { query: "HELLO" }),
    'No elements matched "HELLO".');
  assert.equal(await setValue(page, textRef, "hello"),
    `Set [ref_${textRef}] to "hello"`);
  assert.match(await content(page, "get_page_text"), /Text: hello/);
  const found = await content(page, "find", { query: "ELLO" });
  assert.ok(found.split("\n").includes(
    `[ref_${textRef}] textbox "Controlled text" value="hello"`,
  ));
  report("find: input value substring is visible in the result");
  assert.equal(await setValue(page, selectRef, "Beta"),
    `Set [ref_${selectRef}] to "b"`);
  assert.match(await content(page, "get_page_text"), /Select: b/);
  await assert.rejects(setValue(page, selectRef, "Zeta"),
    /TOOL_ERROR:.*Available options:.*Alpha.*Beta/);
  assert.match(await content(page, "get_page_text"), /Select: b/);
  report("form_input: native setter, select label, unchanged unmatched select");
}

async function verifyChecks(page: Page, tree: string): Promise<void> {
  for (const [role, label, value, name] of [
    ["checkbox", "Enabled", true, "Checkbox"],
    ["radio", "Preferred", "true", "Radio"],
  ] as const) {
    const ref = extractRef(tree, role, label);
    assert.ok((await content(page, "get_page_text"))
      .includes(`${name}: false; changes: 0`));
    assert.equal(await setValue(page, ref, value), `Set [ref_${ref}] checked=true`);
    assert.ok((await content(page, "get_page_text"))
      .includes(`${name}: true; changes: 1`));
    await setValue(page, ref, true);
    assert.ok((await content(page, "get_page_text"))
      .includes(`${name}: true; changes: 1`));
    await assert.rejects(setValue(page, ref, "yes"), /TOOL_ERROR:.*Expected/);
  }
  report("form_input: checkbox and radio, repeated state, invalid boolean");
}

async function verifyBlockedChecks(page: Page, tree: string): Promise<void> {
  const radio = extractRef(tree, "radio", "Preferred");
  await assert.rejects(setValue(page, radio, false),
    /TOOL_ERROR:.*select another radio in the group instead/);
  const afterRadio = await content(page, "read_page");
  assert.ok(afterRadio.includes(`radio "Preferred" [ref_${radio}] checked="true"`));
  assert.match(await content(page, "get_page_text"), /Radio: true; changes: 1/);
  for (const label of ["Disabled check", "Blocked check"]) {
    const ref = extractRef(tree, "checkbox", label);
    await assert.rejects(setValue(page, ref, true), /TOOL_ERROR:.*checked=true/);
    const after = await content(page, "read_page");
    const line = after.split("\n").find((line) => line.includes(`[ref_${ref}]`));
    assert.ok(line?.includes('checked="false"'), `Unexpected state: ${line}`);
  }
  const checkbox = extractRef(tree, "checkbox", "Enabled");
  assert.equal(await setValue(page, checkbox, false),
    `Set [ref_${checkbox}] checked=false`);
  assert.match(await content(page, "get_page_text"), /Checkbox: false; changes: 2/);
  report("form_input: radio false, disabled, preventDefault, checkbox false");
}

async function verifyOtherControls(page: Page, tree: string): Promise<void> {
  const file = extractRef(tree, "button", "Upload");
  const div = extractRef(tree, "group", "Plain block");
  await assert.rejects(setValue(page, file, "x"), /TOOL_ERROR:.*file inputs/);
  await assert.rejects(setValue(page, div, "x"), /TOOL_ERROR:.*cannot set.*div/);
  const notes = extractRef(tree, "textbox", "Notes");
  await setValue(page, notes, 42);
  assert.match(await content(page, "get_page_text"), /Notes: 42/);
  const editable = extractRef(tree, "textbox", "Editable");
  await setValue(page, editable, "Edited content sentinel");
  assert.match(await content(page, "get_page_text"), /Edited content sentinel/);
  await assert.rejects(setValue(page, 2147483647, "x"), /TOOL_ERROR:/);
  report("form_input: textarea, editable, file/div/missing-node errors");
}

async function main(): Promise<void> {
  let client: SocketClient | undefined;
  try {
    await mkdir(new URL("../artifacts/", import.meta.url), { recursive: true });
    const environment = await startEnvironment();
    client = await SocketClient.connect(environment.socketPath);
    const { tabId } = TabSchema.parse(await client.request("tabs_create", {}));
    const page = { client, tabId };
    await verifyArticle(page);
    await navigate(page, "form-page.html");
    await verifyFind(page);
    const tree = await content(page, "read_page");
    await writeFile(new URL("../artifacts/p1-form-tree.txt", import.meta.url), tree);
    await verifyValues(page, tree);
    await verifyChecks(page, tree);
    await verifyBlockedChecks(page, tree);
    await verifyOtherControls(page, tree);
    await client.request("tabs_close", { tabIds: [tabId] });
    report("P1 tools aggregate");
  } finally {
    client?.close();
    await cleanEnvironment();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`P1 E2E failed: ${message}\n`);
  process.exitCode = 1;
});
