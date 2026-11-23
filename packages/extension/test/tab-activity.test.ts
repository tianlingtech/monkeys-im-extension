import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

const allowed = async () => true;
const update = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../src/tools/visual-feedback.js", () => ({ setOperationActivity: update }));
let mock: ReturnType<typeof createChromeMock>;
beforeEach(() => {
  vi.resetModules(); vi.useFakeTimers(); vi.setSystemTime(100_000);
  update.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mock = createChromeMock(); vi.stubGlobal("chrome", mock);
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });
function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  return { promise, resolve };
}

it("keeps overlapping calls active until the last one finishes", async () => {
  const { withToolActivity } = await import("../src/tools/tab-activity.js");
  const a = deferred(); const b = deferred();
  const first = withToolActivity("read_page", { tabId: 1 }, 1000, () => a.promise, allowed);
  const second = withToolActivity("wait_for", { tabId: 1 }, 2000, () => b.promise, allowed);
  await vi.advanceTimersByTimeAsync(0);
  expect(update.mock.calls.at(-1)?.slice(0, 3)).toEqual([1, 107_000, 0]);
  a.resolve("a"); expect(await first).toBe("a");
  expect(update.mock.calls.at(-1)?.slice(0, 3)).toEqual([1, 107_000, 103_000]);
  b.resolve("b"); expect(await second).toBe("b");
  expect(update.mock.calls.at(-1)?.slice(0, 3)).toEqual([1, 0, 103_000]);
  expect(update.mock.calls.map(call => call[3]))
    .toEqual([...update.mock.calls.map(call => call[3])].sort((a, b) => a - b));
});

it("isolates tabs, restores at navigation, and stops after removal", async () => {
  const { withTabActivity } = await import("../src/tools/tab-activity.js");
  const a = deferred(); const b = deferred();
  const first = withTabActivity(1, undefined, () => a.promise, allowed);
  const second = withTabActivity(2, undefined, () => b.promise, allowed);
  await vi.advanceTimersByTimeAsync(0);
  update.mockClear();
  mock.webNavigation.onCommitted.emit({ tabId: 1, frameId: 0 } as any);
  mock.webNavigation.onCommitted.emit({ tabId: 2, frameId: 7 } as any);
  await vi.advanceTimersByTimeAsync(0);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0]?.[0]).toBe(1);
  mock.tabs.onRemoved.emit(1, { windowId: 1, isWindowClosing: false });
  a.resolve("a"); await first;
  expect(update).toHaveBeenCalledTimes(1);
  b.resolve("b"); await second;
  expect(update.mock.calls.at(-1)?.slice(0, 3)).toEqual([2, 0, 103_000]);
});

it("does not block real work on stalled decoration or replace its errors", async () => {
  update.mockImplementation(async () => await new Promise(() => {}));
  const { withTabActivity } = await import("../src/tools/tab-activity.js");
  const action = vi.fn(async () => { throw new Error("Real action failed."); });
  const result = withTabActivity(1, 1000, action, allowed);
  const rejected = expect(result).rejects.toThrow("Real action failed.");
  await vi.advanceTimersByTimeAsync(99); expect(action).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(102); await rejected;
  expect(action).toHaveBeenCalledOnce();
});

it("keeps history and profile queries out of page activity", async () => {
  const { withToolActivity } = await import("../src/tools/tab-activity.js");
  const action = vi.fn(async () => ({ ok: true }));
  await withToolActivity("observation_history", { tabId: 1 }, 1000, action, allowed);
  await withToolActivity("profiles_list", {}, 1000, action, allowed);
  await withToolActivity("graphics_diagnostics", { tabId: 1 }, 1000, action, allowed);
  expect(update).not.toHaveBeenCalled();
  expect(action).toHaveBeenCalledTimes(3);
});

it("logs injection failure and preserves success, then expires recent state", async () => {
  update.mockRejectedValue(new Error("Decoration failed."));
  const { withTabActivity } = await import("../src/tools/tab-activity.js");
  expect(await withTabActivity(1, 1000, async () => 42, allowed)).toBe(42);
  expect(console.warn).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3001);
  update.mockClear();
  mock.webNavigation.onDOMContentLoaded.emit({ tabId: 1, frameId: 0 } as any);
  await vi.advanceTimersByTimeAsync(0);
  expect(update).not.toHaveBeenCalled();
});


it("never decorates disallowed targets and rechecks ownership before restoring", async () => {
  const { withTabActivity } = await import("../src/tools/tab-activity.js");
  expect(await withTabActivity(1, 1000, async () => 42, async () => false)).toBe(42);
  expect(update).not.toHaveBeenCalled();
  const pending = deferred();
  let owned = true;
  const operation = withTabActivity(2, 1000, () => pending.promise, async () => owned);
  await vi.advanceTimersByTimeAsync(0);
  expect(update).toHaveBeenCalledOnce();
  owned = false;
  mock.webNavigation.onCommitted.emit({ tabId: 2, frameId: 0 } as any);
  await vi.advanceTimersByTimeAsync(0);
  pending.resolve("done"); await operation;
  expect(update).toHaveBeenCalledOnce();
});

it("extends one relay lease and throttles relay injections", async () => {
  const { touchRelayActivity } = await import("../src/tools/tab-activity.js");
  touchRelayActivity(1, allowed);
  await vi.advanceTimersByTimeAsync(0);
  expect(update.mock.calls.at(-1)?.slice(0, 3)).toEqual([1, 102_000, 105_000]);
  await vi.advanceTimersByTimeAsync(500);
  touchRelayActivity(1, allowed);
  await vi.advanceTimersByTimeAsync(0);
  expect(update).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600);
  touchRelayActivity(1, allowed);
  await vi.advanceTimersByTimeAsync(0);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls.at(-1)?.slice(0, 3)).toEqual([1, 103_100, 106_100]);
});
