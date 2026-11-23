import assert from "node:assert/strict";
import { z } from "zod";
import { exec, refsFor } from "./example-needs-helpers.js";
import { FileInputInspector, FileMetadata, FileSnapshot }
  from "./file-input-consumption-inspector.js";
import type { EnvironmentState } from "./environment.js";
import type { Case, Harness } from "./user-needs-harness.js";

const Selection = z.object({ files: z.array(FileMetadata), cleared: z.boolean(),
  verification: z.enum(["current-state", "trusted-event"]),
  inputState: z.enum(["retained", "cleared", "removed", "changed"]) });
type Files = { paths: string[]; metadata: { name: string; size: number }[] };
const basic = (files: { name: string; size: number }[]) =>
  files.map(({ name, size }) => ({ name, size }));

async function prepare(h: Harness, mode: string) {
  await h.raw("navigate", { url: `${h.origin}/?mode=${mode}` });
  const refs = await refsFor(h, { name: "Fixture file", exact: true });
  assert.equal(refs.length, 1);
  return refs[0]!;
}

async function inspector(h: Harness, state: EnvironmentState) {
  const frames = z.array(z.object({ frameId: z.string(), parentFrameId: z.string()
    .nullable() })).parse((await h.json("get_page_text", { includeFrames: true })).frames);
  const root = frames.find(row => row.parentFrameId === null);
  assert.ok(root);
  return FileInputInspector.connect(state, root.frameId, root.frameId, "mie-file-input");
}

async function snapshot(h: Harness) {
  return FileSnapshot.parse(await exec(h, "return window.fileConsumptionSnapshot();"));
}

function verifyEvents(value: z.infer<typeof FileSnapshot>, files: Files) {
  assert.deepEqual(value.events.map(event => event.type), ["input", "change"]);
  assert.ok(value.events.every(event => event.trusted));
  assert.equal(value.deliveries.length, 1);
  assert.deepEqual(basic(value.deliveries[0]!.files), files.metadata.slice(0, 1));
}

async function consumed(h: Harness, state: EnvironmentState, files: Files, mode: string) {
  const backendNodeId = await prepare(h, mode);
  const observer = await inspector(h, state);
  try {
    const before = await observer.listenerCounts();
    const result = Selection.parse(await h.json("set_input_files", {
      backendNodeId, files: files.paths.slice(0, 1),
    }));
    if (mode === "async-clear") {
      await exec(h, `const deadline = Date.now() + 1000;
        while (!fileConsumptionState.changed && Date.now() < deadline)
          await new Promise(resolve => setTimeout(resolve, 10)); return true;`);
    }
    const page = await snapshot(h);
    verifyEvents(page, files);
    assert.equal(result.cleared, false);
    assert.deepEqual(basic(result.files), files.metadata.slice(0, 1));
    const expected = mode === "keep" ? "retained" : mode === "change-mismatch"
      ? "changed" : ["change-remove", "change-replace"].includes(mode)
        ? "removed" : "cleared";
    if (mode === "async-clear") {
      assert.ok(["retained", "cleared"].includes(result.inputState));
      assert.deepEqual(page.currentFiles, []);
    } else {
      assert.equal(result.inputState, expected);
      assert.equal(result.verification, expected === "retained"
        ? "current-state" : "trusted-event");
    }
    const after = await observer.listenerCounts();
    assert.deepEqual(after, before);
    h.evidence.push({ result, page, listenersBefore: before, listenersAfter: after });
    await h.screenshot(`file-fixed-${mode}`);
  } finally { observer.close(); }
}

async function uncertain(h: Harness, state: EnvironmentState, files: Files, mode: string) {
  const backendNodeId = await prepare(h, mode);
  const observer = await inspector(h, state);
  try {
    const before = await observer.listenerCounts();
    await assert.rejects(h.raw("set_input_files", { backendNodeId,
      files: files.paths.slice(0, 1) }), error => {
      assert.match(String(error), /FILE_SELECTION_UNCONFIRMED/);
      assert.match(String(error), /may already have processed/);
      assert.match(String(error), /do not retry automatically/);
      return true;
    });
    const page = await snapshot(h);
    verifyEvents(page, files);
    if (mode === "early-clear") assert.deepEqual(page.currentFiles, []);
    else assert.equal(page.currentFiles[0]?.name, "replacement.txt");
    const after = await observer.listenerCounts();
    assert.deepEqual(after, before);
    h.evidence.push({ page, calls: 1, listenersBefore: before, listenersAfter: after });
    await h.screenshot(`file-unconfirmed-${mode}`);
  } finally { observer.close(); }
}

async function clear(h: Harness, files: Files) {
  const backendNodeId = await prepare(h, "keep");
  await h.raw("set_input_files", { backendNodeId, files: files.paths.slice(0, 1) });
  const result = Selection.parse(await h.json("set_input_files", {
    backendNodeId, files: [],
  }));
  assert.deepEqual(result, { files: [], cleared: true,
    verification: "current-state", inputState: "cleared" });
  const page = await snapshot(h);
  assert.equal(page.deliveries.length, 1);
  assert.deepEqual(page.currentFiles, []);
  assert.deepEqual(page.events.map(event => [event.type, event.trusted]),
    [["input", true], ["change", true], ["input", false], ["change", false]]);
  await h.screenshot("file-explicit-clear");
}

async function guards(h: Harness, files: Files) {
  for (const configure of ["input.disabled = true;", "input.webkitdirectory = true;",
    "input.multiple = false;"]) {
    const backendNodeId = await prepare(h, "keep");
    await exec(h, `const input = document.getElementById('file'); ${configure}
      return true;`);
    await assert.rejects(h.raw("set_input_files", { backendNodeId, files: files.paths }));
    assert.deepEqual((await snapshot(h)).events, []);
  }
  const backendNodeId = await prepare(h, "keep");
  await assert.rejects(h.raw("set_input_files", { backendNodeId,
    files: [files.paths[0]! + ".missing"] }));
  assert.deepEqual((await snapshot(h)).events, []);
}

export function fileInputConsumptionCases(state: EnvironmentState,
  files: Files): readonly Case[] {
  return [
    ...["keep", "change-clear", "async-clear", "input-clear", "change-remove",
      "change-replace", "change-mismatch"].map(mode => ({
      name: `select-${mode}`, run: (h: Harness) => consumed(h, state, files, mode),
    })),
    ...["early-clear", "early-mismatch"].map(mode => ({ name: `unconfirmed-${mode}`,
      run: (h: Harness) => uncertain(h, state, files, mode) })),
    { name: "explicit-files-empty", run: h => clear(h, files) },
    { name: "file-input-preflight-guards", run: h => guards(h, files) },
  ];
}
