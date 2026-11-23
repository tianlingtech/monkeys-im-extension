import assert from "node:assert/strict";
import { z } from "zod";
import { exec, refsFor } from "./example-needs-helpers.js";
import { FileInputInspector, FileSnapshot }
  from "./file-input-consumption-inspector.js";
import type { EnvironmentState } from "./environment.js";
import type { Case, Harness } from "./user-needs-harness.js";

async function frameCase(h: Harness, state: EnvironmentState, file: string,
  size: number, cross: boolean, mode: string) {
  await h.raw("navigate", { url: `${h.origin}/?mode=keep` });
  const origin = cross ? h.origin.replace("127.0.0.1", "localhost") : h.origin;
  const url = `${origin}/?mode=${mode}`;
  await exec(h, `await new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    const timer = setTimeout(() => reject(new Error('Fixture frame timed out')), 3000);
    frame.onload = () => { clearTimeout(timer); resolve(true); };
    frame.style.width='700px'; frame.style.height='450px';
    frame.src=${JSON.stringify(url)}; document.body.prepend(frame);
  }); return true;`);
  const frames = z.array(z.object({ frameId: z.string(), url: z.string(),
    parentFrameId: z.string().nullable() }))
    .parse((await h.json("get_page_text", { includeFrames: true })).frames);
  const root = frames.find(row => row.parentFrameId === null);
  const child = frames.find(row => row.url === url && row.parentFrameId !== null);
  assert.ok(root && child);
  const refs = await refsFor(h, { frameId: child.frameId, name: "Fixture file", exact: true });
  assert.equal(refs.length, 1);
  const observer = await FileInputInspector.connect(state,
    cross ? child.frameId : root.frameId, child.frameId, "mie-frame-actions");
  try {
    if (cross) {
      const targets = z.array(z.object({ targetId: z.string(), type: z.string() }))
        .parse((await observer.native.send("Target.getTargets")).targetInfos);
      assert.ok(targets.some(row => row.targetId === child.frameId && row.type === "iframe"));
      h.evidence.push({ oopifTarget: child.frameId });
    }
    await assert.rejects(h.raw("set_input_files", { frameId: root.frameId,
      backendNodeId: refs[0], files: [file] }));
    const before = await observer.listenerCounts();
    const result = await h.json("set_input_files", { frameId: child.frameId,
      backendNodeId: refs[0], files: [file] });
    assert.equal(result.verification, "trusted-event");
    assert.equal(result.inputState, mode === "change-remove" ? "removed" : "cleared");
    assert.equal(result.cleared, false);
    const statusRef = await h.ref("status", "File events", child.frameId);
    const text = (await h.json("inspect_element", { frameId: child.frameId,
      backendNodeId: statusRef })).text;
    const page = FileSnapshot.parse(JSON.parse(z.string().parse(text)));
    assert.equal(page.deliveries.length, 1);
    assert.deepEqual(page.deliveries[0]!.files.map(row => [row.name, row.size]),
      [["synthetic.txt", size]]);
    assert.deepEqual(page.events.map(event => [event.type, event.trusted]),
      [["input", true], ["change", true]]);
    assert.deepEqual(await observer.listenerCounts(), before);
    assert.deepEqual(await exec(h, "return fileConsumptionState.events;"), []);
    h.evidence.push({ page, before, result });
    await h.screenshot(`file-${cross ? "oopif" : "same-frame"}-${mode}`);
  } finally { observer.close(); }
  await h.reset();
  await assert.rejects(h.raw("set_input_files", { frameId: child.frameId,
    backendNodeId: refs[0], files: [file] }));
}

export function fileInputFrameCases(state: EnvironmentState, file: string,
  size: number): readonly Case[] {
  return [false, true].flatMap(cross => ["change-clear", "change-remove"].map(mode => ({
    name: `${cross ? "oopif" : "same-frame"}-${mode}`,
    run: (h: Harness) => frameCase(h, state, file, size, cross, mode),
  })));
}
