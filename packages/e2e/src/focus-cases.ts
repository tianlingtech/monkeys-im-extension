import assert from "node:assert/strict";
import { z } from "zod";
import type { SocketClient } from "./socket-client.js";
import type { FocusObserver } from "./focus-observer.js";
import type { startFocusFixture } from "./focus-fixture.js";

type Fixture = Awaited<ReturnType<typeof startFocusFixture>>;
const TabState = z.object({ id: z.number(), url: z.string().nullable(),
  pendingUrl: z.string().nullable(), status: z.string().nullable(),
  active: z.boolean(), debuggerTargets: z.array(z.object({ attached: z.boolean() })) });

export class FocusCases {
  readonly evidence: unknown[] = [];
  readonly tabs: number[] = [];
  constructor(readonly client: SocketClient, readonly observer: FocusObserver,
    readonly fixture: Fixture) {}

  async call(tool: string, args: Record<string, unknown>) {
    const start = Date.now();
    try {
      const result = await this.client.request(tool, args);
      this.evidence.push({ tool, args, result, start, elapsedMs: Date.now() - start });
      return result;
    } catch (error) {
      this.evidence.push({ tool, args, error: String(error), start,
        elapsedMs: Date.now() - start });
      throw error;
    }
  }

  async snapshot(tabId: number, stage: string) {
    const raw = await this.observer.tab(tabId);
    this.evidence.push({ stage, at: Date.now(), tab: raw });
    return TabState.parse(raw);
  }

  async create(name: string, pending: boolean) {
    const path = `/hold/${name}`;
    const args = pending ? { url: this.fixture.origin + path } : {};
    const result = await this.call("tabs_create", args);
    const tabId = z.number().int().positive().parse(result.tabId);
    this.tabs.push(tabId);
    if (pending) await this.waitForRequest(path);
    const before = await this.snapshot(tabId, "before-first-tool");
    assert.equal(before.active, false);
    assert.ok(before.debuggerTargets.every(target => !target.attached));
    if (pending) {
      assert.equal(before.status, "loading");
      assert.equal(before.pendingUrl, this.fixture.origin + path);
    }
    return tabId;
  }

  async waitForRequest(path: string) {
    const deadline = Date.now() + 5000;
    while (!this.fixture.pending(path)) {
      if (Date.now() >= deadline) throw new Error(`Held request missing: ${path}.`);
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  }

  async firstTool(name: string, tool: string, pending: boolean) {
    const tabId = await this.create(name, pending);
    const args = tool === "navigate"
      ? { tabId, url: `${this.fixture.origin}/fast` } : { tabId };
    await this.call(tool, args);
    const after = await this.snapshot(tabId, "after-first-tool");
    assert.ok(after.debuggerTargets.some(target => target.attached));
    if (tool !== "navigate") {
      if (pending) assert.equal(after.pendingUrl,
        `${this.fixture.origin}/hold/${name}`);
      await this.call("navigate", { tabId, url: `${this.fixture.origin}/fast` });
    }
    const settled = await this.snapshot(tabId, "after-fast-navigation");
    assert.equal(settled.status, "complete");
    assert.equal(settled.url, `${this.fixture.origin}/fast`);
    await this.call("read_page", { tabId });
    await this.call("read_network_requests", { tabId });
  }

  async concurrent() {
    const tabId = await this.create("concurrent", false);
    const results = await Promise.allSettled([
      this.call("read_page", { tabId }),
      this.call("read_network_requests", { tabId }),
    ]);
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
    }
    await this.snapshot(tabId, "after-concurrent-first-tools");
    await this.call("navigate", { tabId, url: `${this.fixture.origin}/fast` });
  }

  async slowCommit() {
    const tabId = await this.create("slow-commit", true);
    const timer = setTimeout(() => this.fixture.release("/hold/slow-commit"), 1000);
    try {
      await this.call("read_page", { tabId });
      await this.snapshot(tabId, "before-slow-commit");
      const result = await this.call("wait_for", { tabId, selector: "h1",
        state: "text", expected: "Slow ready", timeoutMs: 5000 });
      assert.equal(JSON.parse(z.string().parse(result.content)).matched, true);
      await this.snapshot(tabId, "after-slow-commit");
    } finally {
      clearTimeout(timer);
    }
  }
}
