import assert from "node:assert/strict";
import { z } from "zod";
import { exec, refsFor } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";
import { diagnosticCdp } from "./browser-failure-observer.js";
import type { EnvironmentState } from "./environment.js";

async function frameType(h: Harness) {
  const frames = z.array(z.object({ frameId: z.string(), url: z.string() }))
    .parse((await h.json("get_page_text", { includeFrames: true })).frames);
  const child = frames.find(frame => frame.url === `${h.origin}/frame`);
  const main = frames.find(frame => frame.url === `${h.origin}/`);
  assert.ok(child && main, "Main and child frames must be discoverable.");
  const backendNodeId = await h.ref("textbox", "Frame input", child.frameId);
  await h.raw("computer", { action: "type", frameId: child.frameId,
    backendNodeId, text: "inside-frame" });
  assert.equal(await exec(h, `return document.querySelector('iframe')
    .contentDocument.getElementById('frame-input').value;`), "inside-frame");
  await h.raw("computer", { action: "click", frameId: child.frameId,
    backendNodeId });
  const selection = z.object({ value: z.string(), start: z.number(), end: z.number() })
    .parse(await exec(h, `const node = document.querySelector('iframe')
      .contentDocument.getElementById('frame-input');
      return { value: node.value, start: node.selectionStart, end: node.selectionEnd };`));
  await h.raw("computer", { action: "type", text: "-focused" });
  assert.equal(await exec(h, `return document.querySelector('iframe')
    .contentDocument.getElementById('frame-input').value;`),
  selection.value.slice(0, selection.start) + "-focused" +
    selection.value.slice(selection.end));
  await assert.rejects(h.raw("computer", { action: "type", frameId: main.frameId,
    backendNodeId, text: "wrong-frame" }));
  assert.equal(await exec(h, "return document.getElementById('input').value;"), "");
  await h.screenshot("frame-type");
  await h.reset();
  await assert.rejects(h.raw("computer", { action: "type", frameId: child.frameId,
    backendNodeId, text: "stale-frame" }));
  await assert.rejects(h.raw("find", { role: "textbox", frameId: child.frameId,
    within: backendNodeId, timeoutMs: 1000 }));
}

async function crossFrameType(h: Harness, state: EnvironmentState,
  nested = false, suffix = "") {
  const outer = `${h.origin.replace("127.0.0.1", "localhost")}` +
    (nested ? "/nested" : "/frame");
  const url = nested ? `${h.origin}/frame` : outer;
  await exec(h, `await new Promise((resolve, reject) => {
    const frame = document.querySelector('iframe');
    const timer = setTimeout(() => reject(new Error('Frame load timeout')), 3000);
    frame.onload = () => { clearTimeout(timer); resolve(true); };
    frame.src = ${JSON.stringify(outer)};
  }); return true;`);
  const frames = z.array(z.object({ frameId: z.string(), url: z.string() }))
    .parse((await h.json("get_page_text", { includeFrames: true })).frames);
  const child = frames.find(frame => frame.url === url);
  assert.ok(child, "Cross-site frame must load.");
  const native = await diagnosticCdp(state);
  try {
    const targets = await native.send("Target.getTargets", {});
    const infos = z.array(z.object({ type: z.string(), url: z.string() }))
      .parse(targets.targetInfos);
    assert.ok(infos.some(row => row.type === "iframe" && row.url === outer),
      "Native Chrome must confirm an OOPIF target.");
    h.evidence.push({ nativeTargets: targets });
  } finally { native.close(); }
  const backendNodeId = await h.ref("textbox", "Frame input", child.frameId);
  await h.raw("computer", { action: "click", frameId: child.frameId,
    backendNodeId });
  try {
    await h.raw("computer", { action: "type", text: "oopif-focused" });
  } catch (error) {
    h.evidence.push({ focusAfterError: await exec(h,
      "return await window.modelsSnapshotFocus();") });
    await h.screenshot((nested ? "nested-oopif-type-error" : "oopif-type-error")
      + suffix);
    throw error;
  }
  h.evidence.push({ focusAfterType: await exec(h,
    "return await window.modelsSnapshotFocus();") });
  const value = await h.json("inspect_element", {
    frameId: child.frameId, backendNodeId,
  });
  assert.equal(value.value, "oopif-focused");
  assert.equal(await exec(h, "return document.getElementById('input').value;"), "");
  await h.screenshot((nested ? "nested-oopif-focused-type" : "oopif-focused-type")
    + suffix);
}

async function inertFind(h: Harness) {
  await exec(h, `const node = document.getElementById('textarea');
    node.inert = true;
    setTimeout(() => { node.inert = false; }, 500); return true;`);
  assert.equal((await refsFor(h, { role: "textbox", name: "Controlled textarea",
    exact: true, timeoutMs: 0 })).length, 0);
  const result = await h.raw("find", { role: "textbox", name: "Controlled textarea",
    exact: true, timeoutMs: 2000 });
  assert.deepEqual(z.object({ matched: z.boolean(), timedOut: z.boolean() })
    .parse(result), { matched: true, timedOut: false });
  assert.match(z.string().parse(result.content), /\[ref_\d+\]/);
  const immediate = await h.raw("find", { role: "textbox", name: "Absent" });
  assert.deepEqual(Object.keys(immediate), ["content"]);
  const timed = await h.raw("find", { role: "textbox", name: "Absent",
    timeoutMs: 200 });
  assert.deepEqual(z.object({ matched: z.boolean(), timedOut: z.boolean() })
    .parse(timed), { matched: false, timedOut: true });
  await h.screenshot("find-inert-released");
}

export const modelsFrameCases: readonly Case[] = [
  { name: "frame-type-isolation-and-stale-ref", run: frameType },
  { name: "find-inert-and-timeout-shapes", run: inertFind },
];

export const modelsOopifCases = (state: EnvironmentState): readonly Case[] =>
  [false, true].map(nested => ({
    name: `${nested ? "nested-" : ""}oopif-existing-focused-type`,
    run: (h: Harness) => crossFrameType(h, state, nested),
  }));

export const modelsNestedRepeatCase = (state: EnvironmentState): Case => ({
  name: "nested-oopif-immediate-repeat-10",
  run: async h => {
    const failures: unknown[] = [];
    for (let index = 0; index < 10; index += 1) {
      await h.reset();
      const startedAt = Date.now();
      try {
        await crossFrameType(h, state, true, `-${index}`);
        h.evidence.push({ repeat: index, startedAt, finishedAt: Date.now(),
          status: "PASS" });
      } catch (error) {
        failures.push(error);
        h.evidence.push({ repeat: index, startedAt, finishedAt: Date.now(),
          status: "FAIL", error: String(error) });
      }
    }
    if (failures.length) throw new AggregateError(failures,
      `${failures.length}/10 immediate nested inputs failed.`);
  },
});
