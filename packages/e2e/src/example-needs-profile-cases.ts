import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { withTab, refsFor } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";

const optionsUrl = "chrome-extension://lbgaeeehmhdbijkgjbeibnnbfonaafde/options.html";

export async function setNote(h: Harness, tabId: number, note: string) {
  await h.wait({ tabId, selector: "#name", state: "value", expected: "default" });
  const ref = (await refsFor(h, { tabId, role: "textbox",
    name: "备注 (可选)", exact: true }))[0];
  assert.ok(ref);
  await h.raw("form_input", { tabId, backendNodeId: ref, value: note });
  const button = (await refsFor(h, { tabId, role: "button",
    name: "保存", exact: true }))[0];
  assert.ok(button);
  await h.raw("computer", { tabId, action: "click", backendNodeId: button });
  await readyAfterSave(h, tabId);
  await h.wait({ tabId, selector: "button", state: "enabled" });
  await h.wait({ tabId, selector: "#status", state: "text", expected: "已连接" });
  await h.wait({ tabId, selector: "#error", state: "text", expected: "" });
}

async function readyAfterSave(h: Harness, tabId: number) {
  await new Promise(resolve => setTimeout(resolve, 2000));
  const deadline = Date.now() + 10_000;
  let last: unknown;
  do {
    try {
      await h.raw("read_page", { tabId });
      return;
    } catch (error) {
      last = error;
      const transient = /NOT_SENT|SENT_LINK_LOST|ECONNRESET|ENOENT|ECONNREFUSED/;
      if (!transient.test(String(error))) {
        throw error;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
  throw new Error("Profile did not reconnect after save.", { cause: last });
}

async function profileNote(h: Harness) {
  await h.screenshot("before-note-http");
  await withTab(h, {}, async (tabId) => {
    await h.raw("navigate", { tabId, url: optionsUrl });
    await h.screenshot("options-open-http");
    await setNote(h, tabId, "synthetic-note-round2");
    await h.screenshot("after-note-http");
    await h.raw("navigate", { tabId, url: optionsUrl });
    await h.wait({ tabId, selector: "#note", state: "value",
      expected: "synthetic-note-round2" });
    const image = await h.raw("computer", { tabId, action: "screenshot" });
    await writeFile(`${h.directory}/profile-note.png`,
      Buffer.from(z.string().parse(image.base64), "base64"));
    await setNote(h, tabId, "N".repeat(200));
    await setNote(h, tabId, "");
    await h.raw("navigate", { tabId, url: optionsUrl });
    await h.wait({ tabId, selector: "#note", state: "value", expected: "" });
    await h.wait({ tabId, selector: "#name", state: "value", expected: "default" });
  });
}

export const profileCases: readonly Case[] = [
  { name: "profile-note", run: profileNote },
];
