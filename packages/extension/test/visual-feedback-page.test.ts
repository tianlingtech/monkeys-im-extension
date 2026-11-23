import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createContext, runInContext } from "node:vm";
import { runFeedbackCommand, type FeedbackCommand }
  from "../src/tools/visual-feedback-page.js";

class Element {
  style: Record<string, string> = {};
  attributes: Record<string, string> = {};
  children: Element[] = [];
  isConnected = false;
  textContent = "";
  setAttribute(key: string, value: string) { this.attributes[key] = value; }
  attachShadow() { return new Element(); }
  append(...children: Element[]) {
    this.children.push(...children);
    for (const child of children) child.isConnected = true;
  }
  remove() { this.isConnected = false; }
}
function fixture() {
  const window: Record<symbol | string, any> = { setTimeout, clearTimeout };
  const root = new Element();
  const document = { documentElement: root, visibilityState: "visible",
    createElement: () => new Element(), createElementNS: () => new Element() };
  const context = createContext({ window, document, Date, Symbol });
  const run = (command: FeedbackCommand) => runInContext(
    `(${runFeedbackCommand.toString()})(${JSON.stringify(command)})`, context,
  );
  const state = () => window[Symbol.for("mie.visual-feedback")];
  return { run, state, window, root };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it("keeps a clear border and label during long operations then fades recent activity", async () => {
  const f = fixture();
  f.run({ kind: "operation", busyUntil: 110_000, recentUntil: 0, revision: 1 });
  f.run({ kind: "activity" });
  await vi.advanceTimersByTimeAsync(4000);
  expect(f.state().glow.style.opacity).toBe("1");
  expect(f.state().glow.style.cssText).toContain("0 0 0 2px");
  expect(f.state().label.textContent).toBe("MIE 正在操作, 请勿干预");
  expect(f.state().host.attributes["aria-hidden"]).toBe("true");
  expect(f.state().host.style.cssText).toContain("pointer-events: none");
  f.run({ kind: "operation", busyUntil: 0, recentUntil: 107_000, revision: 2 });
  expect(f.state().label.textContent).toBe("MIE 刚刚操作");
  await vi.advanceTimersByTimeAsync(3002);
  expect(f.state().glow.style.opacity).toBe("0");
  expect(f.state().label.style.opacity).toBe("0");
});

it("hides a later-created layer until all overlapping captures finish", () => {
  const f = fixture();
  f.run({ kind: "visibility", hidden: true });
  f.run({ kind: "visibility", hidden: true });
  f.run({ kind: "operation", busyUntil: 110_000, recentUntil: 0, revision: 1 });
  expect(f.state().host.style.visibility).toBe("hidden");
  f.run({ kind: "visibility", hidden: false });
  expect(f.state().host.style.visibility).toBe("hidden");
  f.run({ kind: "visibility", hidden: false });
  expect(f.state().host.style.visibility).toBe("visible");
});

it("expires abandoned leases and hidden state, and rejects stale updates", async () => {
  const f = fixture();
  f.run({ kind: "operation", busyUntil: 101_000, recentUntil: 0, revision: 2 });
  f.run({ kind: "operation", busyUntil: 150_000, recentUntil: 0, revision: 1 });
  await vi.advanceTimersByTimeAsync(1002);
  expect(f.state().glow.style.opacity).toBe("0");
  f.run({ kind: "visibility", hidden: true });
  await vi.advanceTimersByTimeAsync(65_001);
  expect(f.state().host.style.visibility).toBe("visible");
  const clean = fixture();
  clean.run({ kind: "operation", busyUntil: 0, recentUntil: 0, revision: 5 });
  clean.run({ kind: "operation", busyUntil: 200_000, recentUntil: 0, revision: 4 });
  expect(clean.state()).toBeUndefined();
});


it("does not leave a permanent lease when the page clock moves backwards", async () => {
  const f = fixture();
  f.run({ kind: "operation", busyUntil: 101_000, recentUntil: 0, revision: 1 });
  vi.setSystemTime(0);
  await vi.advanceTimersByTimeAsync(1002);
  expect(f.state().glow.style.opacity).toBe("0");
});
