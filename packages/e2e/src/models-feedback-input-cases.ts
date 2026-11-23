import assert from "node:assert/strict";
import { exec, refsFor } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";

async function snapshot(h: Harness) {
  return await exec(h, `return {
    input: document.getElementById('input').value,
    textarea: document.getElementById('textarea').value,
    editable: document.getElementById('editable').textContent,
    active: document.activeElement.id,
    state: window.modelsState, events: window.modelsEvents
  };`);
}

async function clearControlled(h: Harness) {
  for (const name of ["Controlled textarea", "Controlled editable"]) {
    const backendNodeId = await h.ref("textbox", name);
    await h.raw("form_input", { backendNodeId, value: "replacement" });
    await h.raw("form_input", { backendNodeId, value: "" });
  }
  await h.click("Render controlled state");
  const actual = await snapshot(h);
  h.evidence.push({ afterRender: actual });
  assert.equal(await exec(h, `return (
    document.getElementById('textarea').value === '' &&
    document.getElementById('editable').textContent === '' &&
    window.modelsState.textarea === '' && window.modelsState.editable === '');
  `), true);
  await h.screenshot("clear-controlled");
}

export async function clearReactControlled(h: Harness) {
  await h.wait({ role: "textbox", name: "React textarea", state: "visible" });
  const backendNodeId = await h.ref("textbox", "React textarea");
  for (const value of ["replacement", ""]) {
    await h.raw("form_input", { backendNodeId, value });
    await h.click("React rerender");
    assert.equal(await exec(h, `return JSON.parse(document
      .getElementById('react-state').textContent).value;`), value);
    assert.equal(await exec(h, `return document
      .querySelector('[aria-label="React textarea"]').value;`), value);
  }
  assert.equal(await exec(h, `return JSON.parse(document
    .getElementById('react-state').textContent).count;`), 2);
  await h.screenshot("react-controlled-cleared");
}

async function targetedType(h: Harness) {
  for (const [name, id] of [["Native input", "input"],
    ["Controlled textarea", "textarea"],
    ["Controlled editable", "editable"]]) {
    const backendNodeId = await h.ref("textbox", name!);
    await h.raw("form_input", { backendNodeId, value: "" });
    await h.click("Local action");
    await h.raw("computer", { action: "type", backendNodeId, text: "typed" });
    assert.equal(await exec(h, `return document.activeElement.id;`), id);
    assert.equal(await exec(h, `const node = document.getElementById(${JSON
      .stringify(id)}); return node.value ?? node.textContent;`), "typed");
  }
  await h.screenshot("targeted-type");
}

async function typeRejections(h: Harness) {
  await h.click("Local action");
  await assert.rejects(h.raw("computer", { action: "type", text: "must-not-type" }));
  for (const name of ["Readonly input", "Disabled input"]) {
    const backendNodeId = await h.ref("textbox", name);
    await assert.rejects(h.raw("computer", {
      action: "type", backendNodeId, text: "must-not-type",
    }));
  }
  const backendNodeId = await h.ref("textbox", "Native input");
  await exec(h, "document.getElementById('input').remove(); return true;");
  await assert.rejects(h.raw("computer", {
    action: "type", backendNodeId, text: "must-not-type",
  }));
  assert.deepEqual(await exec(h, `return ['readonly', 'disabled'].map(id =>
    document.getElementById(id).value);`), ["protected", "protected"]);
}

async function focusedType(h: Harness) {
  await h.raw("computer", { action: "click",
    backendNodeId: await h.ref("textbox", "Native input") });
  assert.equal(await exec(h, "return document.activeElement.id;"), "input");
  await h.raw("computer", { action: "type", text: "focused" });
  assert.equal(await exec(h, "return document.getElementById('input').value;"),
    "focused");
}

async function keyboardRegression(h: Harness) {
  const backendNodeId = await h.ref("textbox", "Controlled textarea");
  await h.raw("computer", { action: "click", backendNodeId });
  assert.equal(await exec(h, "return document.activeElement.id;"), "textarea");
  await h.raw("computer", { action: "key", key: "a", modifiers: ["Meta"] });
  const selected = await exec(h, `const node = document.getElementById('textarea');
    return { active: document.activeElement.id, value: node.value,
      start: node.selectionStart, end: node.selectionEnd };`);
  h.evidence.push({ afterMetaA: selected });
  await h.raw("computer", { action: "key", key: "Backspace" });
  h.evidence.push({ afterBackspace: await snapshot(h) });
  await h.screenshot("keyboard-regression");
  assert.deepEqual(selected, { active: "textarea", value: "hi", start: 0, end: 2 });
  assert.equal(await exec(h, "return document.getElementById('textarea').value;"),
    "");
}

async function delayedFind(h: Harness) {
  await h.click("Schedule delayed target");
  assert.equal((await refsFor(h, { role: "button", name: "Delayed target",
    exact: true, timeoutMs: 0 })).length, 0);
  const found = await refsFor(h, { role: "button", name: "Delayed target",
    exact: true, timeoutMs: 2000 });
  assert.equal(found.length, 1);
  const start = Date.now();
  assert.equal((await refsFor(h, { role: "button", name: "Delayed target",
    exact: true, nth: 1, timeoutMs: 250 })).length, 0);
  assert.ok(Date.now() - start >= 200);
  await assert.rejects(h.raw("find", { role: "button", timeoutMs: -1 }));
  await h.screenshot("delayed-find");
}

export const modelsInputCases: readonly Case[] = [
  { name: "clear-controlled-input", run: clearControlled },
  { name: "type-explicit-target", run: targetedType },
  { name: "type-rejections", run: typeRejections },
  { name: "type-existing-focus", run: focusedType },
  { name: "keyboard-meta-a-backspace", run: keyboardRegression },
  { name: "find-delayed-and-nth", run: delayedFind },
];
