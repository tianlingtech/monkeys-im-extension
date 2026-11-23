import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => { vi.resetModules(); vi.stubGlobal("chrome", createChromeMock()); });
afterEach(() => vi.useRealTimers());

async function fixture() {
  const { observeFileInput } = await import("../src/tools/file-input-observer.js");
  const { matchesFiles } = await import("../src/tools/file-input-state.js");
  class Target {
    listeners = new Map<string, Set<(event: object) => void>>();
    addEventListener(type: string, listener: (event: object) => void) {
      const group = this.listeners.get(type) ?? new Set();
      group.add(listener); this.listeners.set(type, group);
    }
    removeEventListener(type: string, listener: (event: object) => void) {
      this.listeners.get(type)?.delete(listener);
    }
    emit(type: string, event: object) {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
    count() { return [...this.listeners.values()].reduce((sum, rows) => sum + rows.size, 0); }
  }
  const owner = new Target();
  const root = new Target();
  const file = { name: "a.txt", size: 7, type: "text/plain", lastModified: 1 };
  const input = { isConnected: true, ownerDocument: { defaultView: owner },
    getRootNode: () => root };
  let files: typeof file[] = [];
  let broken = false;
  const read = () => {
    if (broken) throw new Error("Read failed.");
    return { connected: input.isConnected, disabled: false, multiple: false,
      directory: false, fileCount: files.length, files: [...files] };
  };
  const probe = runInNewContext(`(${observeFileInput.toString()}).call(
    input, 10, 100, expected, read, matches)`, {
    input, expected: [{ name: "a.txt", size: 7 }], read,
    matches: matchesFiles, setTimeout, clearTimeout,
  });
  const emit = (trusted: boolean, target: unknown = input) => {
    owner.emit("input", { isTrusted: trusted, composedPath: () => [target, root, owner] });
  };
  return { input, file, owner, root, probe, emit,
    setFiles(value: typeof file[]) { files = value; },
    setBroken(value: boolean) { broken = value; } };
}

it("captures matching trusted metadata before application consumption and removes listeners", async () => {
  const f = await fixture();
  f.setFiles([f.file]); f.emit(true); f.setFiles([]);
  f.input.isConnected = false;
  expect(f.probe.finish()).toMatchObject({ connected: false,
    current: { files: [], fileCount: 0 }, matched: { files: [f.file] } });
  expect(f.owner.count() + f.root.count()).toBe(0);
  f.probe.dispose();
  expect(f.owner.count() + f.root.count()).toBe(0);
});

it("rejects synthetic, wrong-target and nonmatching metadata as evidence", async () => {
  const f = await fixture();
  f.setFiles([f.file]); f.emit(false); f.emit(true, {});
  f.setFiles([{ ...f.file, size: 8 }]); f.emit(true);
  f.setFiles([]);
  expect(f.probe.finish().matched).toBeNull();
  expect(f.owner.count() + f.root.count()).toBe(0);
});

it("observes a target within a closed shadow root without stopping handlers", async () => {
  const f = await fixture();
  f.setFiles([f.file]);
  const event = { isTrusted: true, composedPath: () => [f.input, f.root],
    stopPropagation: vi.fn(), preventDefault: vi.fn() };
  f.owner.emit("input", { ...event, composedPath: () => [f.owner] });
  f.root.emit("input", event);
  f.setFiles([]);
  expect(f.probe.finish().matched.files).toEqual([f.file]);
  expect(event.stopPropagation).not.toHaveBeenCalled();
  expect(event.preventDefault).not.toHaveBeenCalled();
});

it("expires abandoned listeners and reports observation errors explicitly", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  f.setBroken(true); f.emit(true); f.setBroken(false);
  await vi.advanceTimersByTimeAsync(100);
  expect(f.owner.count() + f.root.count()).toBe(0);
  expect(f.probe.finish()).toMatchObject({ matched: null,
    observationError: "Unable to inspect file metadata during the trusted event." });
});
