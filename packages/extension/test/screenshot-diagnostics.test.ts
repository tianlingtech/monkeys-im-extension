import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function setup(capture: () => Promise<unknown> = async () => ({ data: "pixels" })) {
  const mock = createChromeMock();
  vi.stubGlobal("chrome", mock);
  mock.tabs.get.mockResolvedValue({ id: 3, windowId: 5, active: false,
    discarded: false, status: "complete", url: "https://private.test/secret",
    title: "private title" });
  mock.debugger.sendCommand.mockImplementation(async (_target, method, params) => {
    if (method === "Page.captureScreenshot") return await capture();
    if (method !== "Runtime.evaluate") return {};
    if (String(params?.expression).includes("mie.visual-feedback")) {
      return { result: { value: 0 } };
    }
    return { result: { value: { width: 390, height: 844, dpr: 2,
      scrollX: 2, scrollY: 900, pageState: { visibilityState: "visible",
        hasFocus: true }, secret: "private body" } } };
  });
  const { computer } = await import("../src/tools/computer.js");
  const trace = await import("../src/diagnostics/screenshot-trace.js");
  await trace.screenshotStore.ready();
  const read = async () => await trace.screenshotDiagnostics({ action: "read" }) as any;
  const shoot = () => computer({ tabId: 3, action: "screenshot",
    clip: { x: 0, y: 300, width: 390, height: 400 } });
  return { mock, computer, trace, read, shoot };
}

it("logs actual parameters and separate physical/page state without content", async () => {
  const { mock, shoot, read } = await setup();
  const image = await shoot();
  await vi.advanceTimersByTimeAsync(0);
  const result = await read();
  expect(image).toMatchObject({ base64: "pixels", diagnosticId: expect.any(String) });
  expect(result.records).toHaveLength(1);
  expect(result.records[0]).toMatchObject({ diagnosticId: image.diagnosticId,
    extensionVersion: "0.9.0", callerOutcome: "success", cdpOutcome: "success",
    cdpLate: false, before: { tab: { active: false }, window: { focused: false } },
    viewport: { scrollY: 900, pageState: { hasFocus: true } },
    captureParams: { captureBeyondViewport: false,
      clip: { x: 2, y: 1200, width: 390, height: 400, scale: 0.5 } } });
  const serialized = JSON.stringify(await mock.storage.local.get(
    "mie.screenshotDiagnostics.v1"));
  for (const secret of ["private.test", "private title", "private body", "pixels"]) {
    expect(serialized).not.toContain(secret);
  }
  expect(result.storageStatus).toBe("saved");
});

it.each(["success", "error"])("keeps timeout separate from late CDP %s", async (outcome) => {
  const pending = deferred<unknown>();
  const { shoot, read } = await setup(() => pending.promise);
  const result = shoot();
  const failure = expect(result).rejects.toMatchObject({ code: "TOOL_ERROR",
    message: "CDP Page.captureScreenshot timed out after 20000ms.",
    data: { diagnosticId: expect.any(String) } });
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(20_000);
  await failure;
  expect((await read()).records[0]).toMatchObject({
    callerOutcome: "timeout", cdpOutcome: "pending", cdpTimedOutAt: expect.any(Number),
  });
  if (outcome === "success") pending.resolve({ data: "late secret image" });
  else pending.reject(new Error("https://secret.test/credentials"));
  await vi.advanceTimersByTimeAsync(0);
  const record = (await read()).records[0];
  expect(record).toMatchObject({ callerOutcome: "timeout", cdpOutcome: outcome,
    cdpLate: true, cdpFinishedAt: expect.any(Number) });
  expect(JSON.stringify(record)).not.toContain("secret");
});

it("correlates concurrent calls independently and records removal/detach", async () => {
  const first = deferred<unknown>();
  const second = deferred<unknown>();
  let count = 0;
  const { mock, shoot, read } = await setup(() => ++count === 1
    ? first.promise : second.promise);
  const one = shoot(); const two = shoot();
  await vi.advanceTimersByTimeAsync(0);
  second.resolve({ data: "two" }); await two;
  mock.debugger.onDetach.emit({ tabId: 3 }, "target_closed");
  mock.tabs.onRemoved.emit(3, { windowId: 5, isWindowClosing: false });
  first.resolve({ data: "one" }); await one;
  const records = (await read()).records;
  expect(new Set(records.map((row: any) => row.diagnosticId)).size).toBe(2);
  expect(records.every((row: any) => row.tabRemovedAt !== undefined
    && row.debuggerDetachedAt !== undefined)).toBe(true);
});

it("does not resurrect cleared records on late replies or after-snapshots", async () => {
  const pending = deferred<unknown>();
  const { shoot, read, trace } = await setup(() => pending.promise);
  const result = shoot();
  await vi.advanceTimersByTimeAsync(0);
  await trace.screenshotDiagnostics({ action: "clear" });
  pending.resolve({ data: "done" });
  expect(await result).toMatchObject({ base64: "done", diagnosticStatus: "unavailable" });
  await vi.advanceTimersByTimeAsync(0);
  expect((await read()).records).toEqual([]);
});

it("survives worker reload and reads a closed tab without CDP activity", async () => {
  const { mock, shoot } = await setup();
  const image = await shoot();
  await vi.advanceTimersByTimeAsync(0);
  mock.tabs.onRemoved.emit(3, { windowId: 5, isWindowClosing: true });
  await vi.advanceTimersByTimeAsync(0);
  vi.resetModules();
  const { screenshotDiagnostics } = await import("../src/diagnostics/screenshot-trace.js");
  mock.debugger.attach.mockClear(); mock.debugger.sendCommand.mockClear();
  mock.tabs.get.mockClear(); mock.windows.get.mockClear();
  const result = await screenshotDiagnostics({ action: "read", tabId: 3,
    diagnosticId: String(image.diagnosticId) }) as any;
  expect(result.records[0]).toMatchObject({ diagnosticId: image.diagnosticId,
    tabRemovedAt: expect.any(Number) });
  expect(mock.debugger.attach).not.toHaveBeenCalled();
  expect(mock.debugger.sendCommand).not.toHaveBeenCalled();
  expect(mock.tabs.get).not.toHaveBeenCalled();
  expect(mock.windows.get).not.toHaveBeenCalled();
});

it("does not replace screenshot success or failure with storage errors", async () => {
  const { mock, shoot, read } = await setup();
  mock.storage.local.set.mockRejectedValue(new Error("Storage private payload"));
  await expect(shoot()).resolves.toMatchObject({ base64: "pixels" });
  await vi.advanceTimersByTimeAsync(0);
  expect(await read()).toMatchObject({ storageError: "write_failed" });
  mock.debugger.sendCommand.mockImplementation(async (_target, method) => {
    if (method === "Page.captureScreenshot") throw new Error("Capture rejected.");
    return { result: { value: { width: 390, height: 844, dpr: 1 } } };
  });
  await expect(shoot()).rejects.toMatchObject({ message: "Capture rejected.",
    data: { diagnosticStatus: "unavailable" } });
});

it("bounds auxiliary window sampling without failing the image", async () => {
  const { mock, shoot, read } = await setup();
  mock.windows.get.mockImplementation(() => new Promise(() => {}));
  const image = shoot();
  await vi.advanceTimersByTimeAsync(100);
  expect(await image).toMatchObject({ base64: "pixels" });
  expect((await read()).records[0].before.status).toBe("timeout");
});

it("retains measured viewport when clip validation fails before capture", async () => {
  const { mock, computer, read } = await setup();
  await expect(computer({ tabId: 3, action: "screenshot",
    clip: { x: 0, y: 800, width: 390, height: 400 } })).rejects
    .toMatchObject({ message: "Screenshot clip must fit inside the viewport." });
  expect((await read()).records[0]).toMatchObject({ callerOutcome: "error",
    cdpOutcome: "not_sent", viewport: { width: 390, height: 844 } });
  expect(mock.debugger.sendCommand.mock.calls.some((call) =>
    call[1] === "Page.captureScreenshot")).toBe(false);
});
