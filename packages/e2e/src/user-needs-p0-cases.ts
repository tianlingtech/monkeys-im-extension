import assert from "node:assert/strict";
import { z } from "zod";
import { type Case, type Harness } from "./user-needs-harness.js";
import { readOwnWindowBounds } from "./user-needs-window.js";

async function hover(h: Harness) {
  await h.raw("hover", { backendNodeId: await h.ref("button", "Hover target") });
  await h.wait({ selector: "#tooltip", state: "visible" });
  const result = await h.wait({
    selector: "#events", state: "text", expected: "clicks=0", match: "contains",
  });
  assert.match(z.string().parse(result.actual.text), /pointer=[1-9]/);
  assert.match(z.string().parse(result.actual.text), /mouse=[1-9]/);
  assert.match(z.string().parse(result.actual.text), /trusted=[1-9]/);
  await h.screenshot("hover");
}

async function frame(h: Harness) {
  const result = await h.json("get_page_text", { includeFrames: true });
  const frames = z.array(z.object({ frameId: z.string(), url: z.string() }))
    .parse(result.frames);
  const child = frames.find((value) => value.url.endsWith("?frame=1"));
  assert.ok(child, "Fixture child frame must be discovered.");
  const backendNodeId = await h.ref("button", "Hover target", child.frameId);
  const main = frames.find((value) => value.url === `${h.origin}/`);
  assert.ok(main, "Fixture main frame must be discovered.");
  await assert.rejects(h.raw("wait_for", {
    frameId: main.frameId, backendNodeId, state: "detached", timeoutMs: 500,
  }), /TOOL_ERROR|frame/i);
  await h.raw("hover", { frameId: child.frameId, backendNodeId });
  await h.wait({ frameId: child.frameId, selector: "#tooltip", state: "visible" });
  await h.wait({ selector: "#events", state: "text",
    expected: "pointer=0 mouse=0 clicks=0 trusted=0" });
  await h.wait({ selector: "#interactions", state: "text",
    expected: "total-clicks=0" });
  await assert.rejects(h.raw("inspect_element", {
    frameId: "invalid-fixture-frame", backendNodeId,
  }), /FRAME|frame|TOOL_ERROR/);
  await h.screenshot("hover-frame");
  await h.reset();
  await assert.rejects(h.raw("hover", { frameId: child.frameId, backendNodeId }),
    /FRAME|frame|TOOL_ERROR|stale/i);
}

async function metrics(h: Harness, tabId: number) {
  const result = await h.json("wait_for", {
    tabId, selector: "#viewport", state: "attached", timeoutMs: 0,
  });
  const text = z.object({ text: z.string() }).parse(result.actual).text;
  return z.object({ width: z.number(), height: z.number(), dpr: z.number() })
    .parse(JSON.parse(text));
}

async function viewport(h: Harness) {
  await new Promise((resolve) => setTimeout(resolve, 150));
  const before = await metrics(h, h.tabId);
  const second = await metrics(h, h.secondTab);
  const windowBefore = await readOwnWindowBounds(h.chromePid);
  h.evidence.push({ windowBefore });
  const actual = await h.json("set_viewport", {
    width: 640, height: 480, deviceScaleFactor: 2, mobile: false,
  });
  assert.equal(actual.width, 640);
  assert.equal(actual.height, 480);
  assert.equal(actual.deviceScaleFactor, 2);
  await h.wait({ selector: "#viewport", state: "text",
    expected: '"width":640,"height":480', match: "contains" });
  const changed = await metrics(h, h.tabId);
  assert.equal(changed.width, 640);
  assert.equal(changed.height, 480);
  const windowAfter = await readOwnWindowBounds(h.chromePid);
  h.evidence.push({ windowAfter });
  assert.deepEqual(windowAfter, windowBefore);
  assert.deepEqual(await metrics(h, h.secondTab), second);
  await h.screenshot("viewport");
  await h.json("set_viewport", {
    width: 390, height: 844, deviceScaleFactor: 3, mobile: true,
  });
  await h.wait({ selector: "#viewport", state: "text",
    expected: '"dpr":3', match: "contains" });
  const mobile = await metrics(h, h.tabId);
  assert.equal(mobile.dpr, 3);
  assert.deepEqual(await metrics(h, h.secondTab), second);
  await h.json("set_viewport", { reset: true });
  await h.wait({ selector: "#viewport", state: "text",
    expected: JSON.stringify(before).slice(0, -1), match: "contains" });
  assert.deepEqual(await metrics(h, h.tabId), before);
  assert.deepEqual(await readOwnWindowBounds(h.chromePid), windowBefore);
}

async function inspect(h: Harness) {
  const layout = await h.inspect("group", "Layout probe");
  assert.equal(layout.tag, "div");
  assert.equal(layout.attrs.title, "Allowed title");
  assert.equal(layout.attrs["data-secret"], undefined);
  assert.equal(layout.attrs.onclick, undefined);
  assert.ok(layout.scrollWidth > layout.clientWidth);
  assert.ok(layout.scrollHeight > layout.clientHeight);
  const normal = await h.inspect("textbox", "Normal field");
  assert.equal(normal.value, "ordinary value");
  assert.equal(normal.attrs.maxlength, "19");
  assert.equal(normal.attrs.value, undefined);
  for (const label of ["Password field", "API token"]) {
    const input = await h.inspect("textbox", label);
    assert.equal(input.sensitive, true);
    assert.equal(input.value, "[REDACTED]");
    assert.doesNotMatch(JSON.stringify(input), /fixture-.*-secret/);
  }
  await h.wait({ selector: "#events", state: "text",
    expected: "pointer=0 mouse=0 clicks=0 trusted=0" });
  const body = await h.wait({ selector: "body", state: "attached" });
  assert.doesNotMatch(JSON.stringify(body.actual), /fixture-.*-secret/);
  await h.screenshot("inspect");
}

async function inspectHidden(h: Harness) {
  const backendNodeId = await h.ref("textbox", "Hideable field");
  await h.click("Hide input");
  const hidden = await h.json("inspect_element", { backendNodeId });
  assert.equal(hidden.sensitive, true);
  assert.equal(hidden.value, "[REDACTED]");
  assert.doesNotMatch(JSON.stringify(hidden), /fixture-hidden-secret/);
  await h.wait({ selector: "#interactions", state: "text",
    expected: "total-clicks=1" });
}

async function longContent(h: Harness) {
  for (const [selector, state, role, label] of [
    ["#long-text", "text", "group", "Long text"],
    ["#long-value", "value", "textbox", "Long value"],
  ]) {
    const backendNodeId = await h.ref(role!, label!);
    for (const target of [{ selector }, { backendNodeId }]) {
      const prefix = await h.wait({ ...target, state, expected: "A".repeat(4000),
        timeoutMs: 100 }, false);
      assert.equal(prefix.actual[`${state}Truncated`], true);
      assert.equal(z.string().parse(prefix.actual[state!]).length, 4000);
      await h.wait({ ...target, state, expected: "Z", match: "contains" });
    }
  }
}

async function asyncWait(h: Harness) {
  await h.wait({ selector: "#changing", state: "disabled" });
  await h.click("Start transitions");
  await h.wait({ selector: "#changing", state: "enabled" });
  await h.wait({ selector: "#value", state: "value",
    expected: "ready value sentinel" });
  await h.wait({ selector: "#text", state: "text", expected: "text sentinel",
    match: "contains" });
  await h.wait({ selector: "#container button", state: "attached" });
  await h.wait({ selector: "#container button", state: "visible" });
  await h.wait({ selector: "#changing", state: "hidden" });
  await h.wait({ selector: "#container button", state: "detached" });
  await h.screenshot("wait-state");
}

async function lifecycle(h: Harness) {
  const backendNodeId = await h.ref("button", "Changing target");
  await h.click("Replace target");
  await h.wait({ selector: "#changing", state: "enabled" });
  await h.wait({ backendNodeId, state: "detached" });
  await h.click("Delayed navigation");
  await h.wait({ state: "url", expected: "/arrived?sentinel=navigation",
    match: "contains" });
  await h.wait({ state: "url", expected: `${h.origin}/arrived?sentinel=navigation` });
  await h.screenshot("wait-navigation");
}

async function errors(h: Harness) {
  const result = await h.wait({ selector: "#absent", state: "attached",
    timeoutMs: 250 }, false);
  assert.ok(result.elapsedMs >= 200 && result.elapsedMs < 2000);
  for (const args of [
    { selector: "#normal", state: "attached", timeoutMs: 20_001 },
    { selector: "[", state: "attached", timeoutMs: 500 },
    { frameId: "invalid-fixture-frame", selector: "body", state: "attached",
      timeoutMs: 500 },
    { selector: 'input[type="password"]', state: "value",
      expected: "fixture-password-secret", timeoutMs: 500 },
  ]) await assert.rejects(h.raw("wait_for", args), /TOOL_ERROR|FRAME|frame/);
  await assert.rejects(h.raw("set_viewport", { width: 0, height: 500 }), /TOOL_ERROR/);
  await assert.rejects(h.raw("inspect_element", { backendNodeId: 2147483647 }),
    /TOOL_ERROR|node/i);
}

export const p0Cases: Case[] = [
  { name: "hover", run: hover }, { name: "frame", run: frame },
  { name: "viewport", run: viewport }, { name: "inspect", run: inspect },
  { name: "inspect-hidden", run: inspectHidden },
  { name: "wait-long-content", run: longContent },
  { name: "wait-state", run: asyncWait }, { name: "wait-lifecycle", run: lifecycle },
  { name: "wait-errors", run: errors },
];
