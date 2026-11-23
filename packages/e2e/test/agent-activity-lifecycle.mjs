import assert from "node:assert/strict";
import { delay } from "./agent-activity-harness.mjs";

async function longWait(h, theme) {
  const page = await h.create(`long-${theme}`, theme);
  await h.evaluate(page, "document.getElementById('edit').focus(); true");
  const call = h.start("wait_for", { tabId: page.tabId, selector: "#ready",
    state: "visible", timeoutMs: 7000 });
  await h.state(page, "busy");
  await delay(3400);
  const busy = await h.snapshot(page, "beyond-original-three-seconds");
  assert.ok(!call.entry.finishedAt);
  assert.equal(busy.labelText, "MIE 正在操作, 请勿干预");
  assert.equal(busy.activeElement, "edit");
  assert.equal(busy.ariaHidden, "true");
  assert.equal(busy.host.pointerEvents, "none");
  assert.match(busy.glow.boxShadow, /0px 0px 0px 2px inset/);
  const shot = await h.shot(page, `active-${theme}-after-3s`);
  assert.ok((await h.pixels(page, shot)).accent > 1000);
  await h.evaluate(page, "activityFixtureReady()");
  const result = JSON.parse((await h.finish(call)).content);
  assert.equal(result.matched, true);
  await h.state(page, "recent");
  await h.shot(page, `recent-${theme}`);
  await h.state(page, "off", 4500);
  const off = await h.snapshot(page, "after-recent-fade");
  assert.ok(off.at - call.entry.finishedAt >= 3000);
  const faded = await h.shot(page, `faded-${theme}`);
  assert.equal((await h.pixels(page, faded)).accent, 0);
}

async function errorRecent(h) {
  const page = await h.create("error-recent");
  const call = h.start("javascript_exec", { tabId: page.tabId,
    expectedOrigin: h.fixture.origin, allowUnsafe: true, code: "throw new Error('activity fixture');" });
  const result = await call.promise;
  assert.equal(result.ok, false);
  assert.match(result.error, /SCRIPT_FAILED/);
  await h.state(page, "recent");
  await h.shot(page, "recent-after-error");
  await h.state(page, "off", 4500);
}

async function concurrency(h) {
  const page = await h.create("same-tab-concurrent");
  const long = h.start("wait_for", { tabId: page.tabId, selector: "#ready",
    state: "visible", timeoutMs: 7000 });
  await h.state(page, "busy");
  const short = h.start("computer", { tabId: page.tabId, action: "wait", milliseconds: 150 });
  await h.finish(short);
  assert.ok(!long.entry.finishedAt);
  await h.state(page, "busy");
  await h.shot(page, "concurrent-short-ended-long-active");
  await h.evaluate(page, "activityFixtureReady()");
  await h.finish(long);
  await h.state(page, "recent");
}

async function isolation(h) {
  const a = await h.create("isolation-a");
  const b = await h.create("isolation-b");
  await h.state(b, "off", 4500);
  const long = h.start("wait_for", { tabId: a.tabId, selector: "#ready",
    state: "visible", timeoutMs: 8000 });
  await h.state(a, "busy");
  await h.state(b, "off");
  await h.tool("get_page_text", { tabId: b.tabId });
  await h.state(b, "recent");
  await h.state(b, "off", 4500);
  assert.ok(!long.entry.finishedAt);
  await h.state(a, "busy");
  await h.shot(a, "isolation-a-active");
  await h.shot(b, "isolation-b-faded");
  await h.evaluate(a, "activityFixtureReady()"); await h.finish(long);
}

async function readonly(h) {
  const page = await h.create("read-management-boundary");
  await h.state(page, "off", 4500);
  await h.evaluate(page, "document.getElementById('sentinel').textContent='Native change'; true");
  await h.content(page);
  await h.tool("tabs_context", {});
  await h.tool("observation_history", { action: "read", tabId: page.tabId });
  await delay(150);
  const stillOff = await h.snapshot(page, "native-and-management-not-active");
  assert.equal(Number(stillOff.glow.opacity), 0);
  await h.tool("read_page", { tabId: page.tabId });
  await h.state(page, "recent");
  await h.shot(page, "read-only-tool-recent");
}

async function navigation(h) {
  const page = await h.create("navigate-start");
  const url = `${h.fixture.origin}/held-document?id=navigation-active`;
  const call = h.start("navigate", { tabId: page.tabId, url, waitUntil: "load" });
  await h.until(() => h.fixture.pending("navigation-active"), Boolean);
  await h.until(() => h.evaluate(page, "location.href"), value => value === url);
  await h.state(page, "busy");
  assert.ok(!call.entry.finishedAt);
  await h.shot(page, "navigation-new-document-active");
  h.fixture.release("navigation-active");
  await h.finish(call); await h.state(page, "recent");
}

async function createPending(h) {
  const url = `${h.fixture.origin}/held-document?id=create-active`;
  const call = h.start("tabs_create", { url, captureNetwork: true });
  try {
    await h.until(() => h.fixture.pending("create-active"), Boolean);
    const tabId = await h.until(() => h.native.evaluate(h.worker,
      `chrome.tabs.query({}).then(rows=>rows.find(row=>row.url===${JSON.stringify(url)}
        || row.pendingUrl===${JSON.stringify(url)})?.id ?? null)`),
    value => typeof value === "number");
    h.managed.add(tabId);
    const page = await h.pageFor(tabId, url);
    await h.state(page, "busy");
    assert.ok(!call.entry.finishedAt);
    await h.shot(page, "new-tab-pending-active");
    h.fixture.release("create-active");
    assert.equal((await h.finish(call)).tabId, tabId);
    await h.state(page, "recent");
  } finally {
    if (h.fixture.pending("create-active")) h.fixture.release("create-active");
    const result = await call.promise;
    if (result.ok) h.managed.add(result.result.tabId);
  }
}

async function requestActive(h) {
  const page = await h.create("request-active");
  const call = h.start("request", { tabId: page.tabId, expectedOrigin: h.fixture.origin,
    url: "/hold?id=request-active", timeoutMs: 5000 });
  await h.until(() => h.fixture.pending("request-active"), Boolean);
  await h.state(page, "busy");
  await h.shot(page, "http-request-active");
  h.fixture.release("request-active"); await h.finish(call);
  await h.state(page, "recent");
}

export const lifecycleCases = [
  ...["light", "dark"].map(theme => ({ name: `lifecycle-long-${theme}`,
    run: h => longWait(h, theme) })),
  { name: "lifecycle-error-recent", run: errorRecent },
  { name: "same-tab-concurrency", run: concurrency },
  { name: "cross-tab-isolation", run: isolation },
  { name: "read-management-native-boundary", run: readonly },
  { name: "navigation-restore", run: navigation },
  { name: "new-tab-lifecycle", run: createPending },
  { name: "request-lifecycle", run: requestActive },
];
