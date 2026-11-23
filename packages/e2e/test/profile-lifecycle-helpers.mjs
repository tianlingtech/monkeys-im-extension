import assert from "node:assert/strict";
import net from "node:net";
import { writeFile } from "node:fs/promises";
import { diagnosticCdp } from "../dist/browser-failure-observer.js";
import { SocketHelloFrameSchema } from "../../tool-defs/dist/socket-protocol.js";

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function readOwnedHello(socketPath) {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath); let buffer = "", finished = false;
    const done = (error, value) => {
      if (finished) return; finished = true; socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setEncoding("utf8"); socket.setTimeout(1500);
    socket.once("timeout", () => done(new Error("Owned hello timeout.")));
    socket.once("error", error => done(error));
    socket.once("end", () => done(new Error("Owned hello ended early.")));
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > 16384) return done(new Error("Owned hello too large."));
      const end = buffer.indexOf("\n"); if (end < 0) return;
      try { done(null, SocketHelloFrameSchema.parse(JSON.parse(buffer.slice(0, end)))); }
      catch (error) { done(error); }
    });
  });
}

export class ProfileLifecycleHarness {
  events = [];
  native;
  worker;
  blankScreenshots = new Set();
  constructor(state, client, directory) { Object.assign(this, { state, client, directory }); }
  async connect() {
    if (this.native) return;
    this.native = await diagnosticCdp(this.state);
    this.worker = await this.native.worker();
  }
  async detach() {
    if (this.native && this.worker) {
      try { await this.native.send("Target.detachFromTarget", { sessionId: this.worker.sessionId }); }
      finally { this.native.close(); this.native = undefined; this.worker = undefined; }
    }
    this.events.push({ phase: "native-detached", at: Date.now() });
  }
  async evaluate(expression) {
    await this.connect(); return await this.native.evaluate(this.worker.sessionId, expression);
  }
  async tool(tool, args = {}) {
    const event = { tool, args, startedAt: Date.now() }; this.events.push(event);
    try { const result = await this.client.request(tool, args); event.result = result; return result; }
    catch (error) { event.error = String(error); throw error; }
    finally { event.finishedAt = Date.now(); }
  }
  async inventory(name) {
    const value = await this.evaluate(`(async () => {
      const tabs=await chrome.tabs.query({});
      const keys=tabs.map(tab=>'mie.tab-owner.'+tab.id);
      const owners=await chrome.storage.session.get(keys);
      return {version:chrome.runtime.getManifest().version,
        tabs:tabs.map(tab=>({id:tab.id,windowId:tab.windowId,url:tab.url,
          groupId:tab.groupId,owner:owners['mie.tab-owner.'+tab.id]??null})),
        windows:(await chrome.windows.getAll()).map(win=>({id:win.id,type:win.type}))};
    })()`);
    this.events.push({ phase: name, browser: value, at: Date.now() }); return value;
  }
  async create(sessionId) {
    return (await this.tool("tabs_create", { sessionId })).tabId;
  }
  async sole(sessionId) {
    const id = await this.create(sessionId);
    const all = await this.inventory("before-native-arrangement");
    const others = all.tabs.filter(tab => tab.id !== id).map(tab => tab.id);
    if (others.length) await this.evaluate(`chrome.tabs.remove(${JSON.stringify(others)}).then(()=>true)`);
    assert.deepEqual((await this.inventory("sole-managed-tab")).tabs.map(tab => tab.id), [id]);
    return id;
  }
  async moveToNewWindow(tabId) {
    return await this.evaluate(`(async () => {
      const tab=await chrome.tabs.get(${tabId});
      const group=await chrome.tabGroups.get(tab.groupId);
      await chrome.tabs.ungroup(${tabId});
      const window=await chrome.windows.create({tabId:${tabId},focused:false});
      const nextGroup=await chrome.tabs.group({tabIds:[${tabId}],
        createProperties:{windowId:window.id}});
      await chrome.tabGroups.update(nextGroup,{title:group.title});
      return {windowId:window.id,tabId:${tabId}};
    })()`);
  }
  async hello(name) {
    const hello = await readOwnedHello(this.state.socketPath);
    this.events.push({ phase: name, hello, at: Date.now() }); return hello;
  }
  async protectedBlank(excludedIds) {
    await this.hello("protected-blank-online-before-native-inspection");
    const browser = await this.inventory("after-protected-close");
    assert.equal(browser.tabs.length, 1); assert.equal(browser.windows.length, 1);
    const blank = browser.tabs[0]; assert.ok(!excludedIds.includes(blank.id));
    assert.equal(blank.url, "about:blank"); assert.equal(blank.groupId, -1);
    assert.equal(blank.owner, null);
    assert.deepEqual((await this.tool("tabs_context")).tabs, []);
    if (!this.blankScreenshots.has(blank.id)) await this.captureBlank(blank);
    return blank;
  }
  async captureBlank(blank) {
    const targets = (await this.native.send("Target.getTargets")).targetInfos
      .filter(row => row.type === "page");
    assert.equal(targets.length, 1); assert.equal(targets[0].url, "about:blank");
    const { sessionId } = await this.native.send("Target.attachToTarget", {
      targetId: targets[0].targetId, flatten: true,
    });
    try {
      await this.native.send("Page.enable", {}, sessionId);
      const shot = await this.native.send("Page.captureScreenshot", {
        format: "png", captureBeyondViewport: false,
      }, sessionId);
      assert.equal(typeof shot.data, "string");
      const bytes = Buffer.from(shot.data, "base64");
      const path = `${this.directory}/protected-blank-${blank.id}.png`;
      await writeFile(path, bytes);
      this.events.push({ phase: "protected-blank-native-viewport", path,
        width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20),
        targetId: targets[0].targetId, tabId: blank.id });
      this.blankScreenshots.add(blank.id);
    } finally { await this.native.send("Target.detachFromTarget", { sessionId }); }
  }
  async audit(ids, ownerSessionId, closerSessionId) {
    const deadline = Date.now() + 2000;
    let records;
    do {
      records = (await this.tool("tabs_context", { includeClosed: true })).closedTabs;
      if (ids.every(id => records.some(row => row.tabId === id && row.closedAt !== null))) break;
      await delay(25);
    } while (Date.now() < deadline);
    for (const id of ids) {
      const entry = records.find(row => row.tabId === id && row.result === "succeeded");
      assert.ok(entry); assert.equal(entry.ownerSessionId, ownerSessionId);
      assert.equal(entry.closerSessionId, closerSessionId); assert.equal(entry.source, "mie");
      assert.ok(entry.closedAt !== null && entry.finishedAt >= entry.requestedAt);
    }
  }
}
