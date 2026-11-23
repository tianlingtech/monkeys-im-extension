import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { activitySnapshot, activityNativeScreenshot, activityPageContent }
  from "../dist/agent-activity-observer.js";

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export class ActivityHarness {
  evidence = [];
  managed = new Set();
  nativeTargets = new Set();
  pending = [];
  constructor(client, native, worker, fixture, directory) {
    Object.assign(this, { client, native, worker, fixture, directory });
  }
  start(tool, args) {
    const entry = { tool, args, startedAt: Date.now() };
    this.evidence.push(entry);
    const promise = this.client.request(tool, args).then(result => {
      entry.finishedAt = Date.now();
      entry.result = result.base64 ? { ...result, base64: `[${result.base64.length} chars]` }
        : result;
      return { ok: true, result };
    }, error => {
      entry.finishedAt = Date.now(); entry.error = String(error);
      return { ok: false, error: String(error) };
    });
    this.pending.push(promise);
    return { entry, promise };
  }
  async finish(call) {
    const value = await call.promise;
    assert.equal(value.ok, true, value.error);
    return value.result;
  }
  async tool(tool, args) { return await this.finish(this.start(tool, args)); }
  async until(work, predicate, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    let value;
    do {
      try { value = await work(); }
      catch (error) {
        if (!/Cannot find context|Execution context was destroyed/.test(String(error))) throw error;
        value = { transientNavigationError: String(error) };
        await delay(25);
        continue;
      }
      if (predicate(value)) return value;
      await delay(25);
    } while (Date.now() < deadline);
    throw new Error(`Native condition timed out: ${JSON.stringify(value)}`);
  }
  async attach(targetId) {
    const { sessionId } = await this.native.send("Target.attachToTarget", {
      targetId, flatten: true,
    });
    await this.native.send("Runtime.enable", {}, sessionId);
    await this.native.send("Page.enable", {}, sessionId);
    return { targetId, sessionId };
  }
  async pageFor(tabId, url) {
    const target = await this.until(async () => {
      const result = await this.native.send("Target.getTargets");
      return result.targetInfos.find(row => row.type === "page" && row.url === url);
    }, value => Boolean(value));
    const page = { ...await this.attach(target.targetId), tabId, url };
    await this.until(() => this.evaluate(page, "Boolean(window.activityFixtureState)"), Boolean);
    return page;
  }
  async create(name, theme = "light") {
    const url = `${this.fixture.origin}/?id=${name}&theme=${theme}`;
    const { tabId } = await this.tool("tabs_create", { url });
    this.managed.add(tabId);
    return await this.pageFor(tabId, url);
  }
  async evaluate(page, expression) {
    return await this.native.evaluate(page.sessionId, expression);
  }
  async snapshot(page, name) {
    const value = await activitySnapshot(this.native, page.sessionId);
    this.evidence.push({ nativeSnapshot: name, tabId: page.tabId, value });
    return value;
  }
  async state(page, kind, timeoutMs = 3000) {
    return await this.until(() => activitySnapshot(this.native, page.sessionId), value => {
      if (kind === "off") return !value.installed || (value.busyUntil <= value.at &&
        value.recentUntil <= value.at && Number(value.glow?.opacity) < 0.01);
      if (kind === "hidden") return value.hiddenCount > 0 && value.host.visibility === "hidden";
      if (kind === "busy") return value.busyUntil > value.at &&
        value.labelText === "MIE 正在操作, 请勿干预" && Number(value.glow?.opacity) > 0.95;
      return value.busyUntil <= value.at && value.recentUntil > value.at &&
        value.labelText === "MIE 刚刚操作" && Number(value.glow?.opacity) > 0.95;
    }, timeoutMs);
  }
  async shot(page, name) {
    const result = await activityNativeScreenshot(this.native, page.sessionId,
      `${this.directory}/${name}.png`);
    this.evidence.push({ nativeScreenshot: result });
    return result.path;
  }
  async pixels(page, path) {
    const base64 = (await readFile(path)).toString("base64");
    const result = await this.evaluate(page, `(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap,0,0);
      const data = ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let accent = 0;
      for(let i=0;i<data.length;i+=4) if(Math.abs(data[i]-245)<8 &&
        Math.abs(data[i+1]-158)<8 && Math.abs(data[i+2]-11)<8) accent++;
      bitmap.close(); return {width:canvas.width,height:canvas.height,accent};
    })()`);
    this.evidence.push({ pixels: path, result }); return result;
  }
  async mieShot(page, name) {
    const value = await this.tool("computer", { tabId: page.tabId, action: "screenshot" });
    const path = `${this.directory}/${name}.png`;
    await writeFile(path, Buffer.from(value.base64, "base64"));
    assert.equal((await this.pixels(page, path)).accent, 0);
    return path;
  }
  async content(page) { return await activityPageContent(this.native, page.sessionId); }
  async closeAll() {
    for (const tabId of this.managed) {
      await this.client.request("tabs_close", { tabIds: [tabId] });
    }
    this.managed.clear();
    for (const targetId of this.nativeTargets) {
      await this.native.send("Target.closeTarget", { targetId });
    }
    this.nativeTargets.clear();
    await Promise.all(this.pending); this.pending = [];
  }
}
