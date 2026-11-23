import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

let api: typeof import("../src/tools/frame-references.js");
let epoch = "first";
const scope = (tabId: number, frameId: string) => ({
  tabId, frameId, target: { targetId: frameId }, contextId: 1, owners: [],
  documents: [{ target: { targetId: frameId }, frameId, loaderId: epoch }],
});

beforeEach(async () => {
  vi.resetModules();
  epoch = "first";
  vi.stubGlobal("chrome", createChromeMock());
  vi.doMock("../src/tools/frame-scope.js", () => ({
    validateFrameScope: async () => undefined,
    withFrameScope: async (tabId: number, frameId: string, work: Function) =>
      await work(scope(tabId, frameId)),
    withFrameNode: async (_scope: unknown, nativeId: number, work: Function) =>
      await work(`object-${nativeId}`),
  }));
  api = await import("../src/tools/frame-references.js");
});

async function read(tabId: number, frameId: string, count = 1): Promise<number[]> {
  let refs: number[] = [];
  await api.withFrameRead(tabId, frameId, async (_scope, issue) => {
    refs = Array.from({ length: count }, (_, index) => issue(index + 1));
    return { content: "fixture", references: refs };
  });
  return refs;
}

async function resolve(tabId: number, frameId: string, ref: number) {
  return await api.withFrameReference(scope(tabId, frameId), ref,
    async (objectId, nativeId) => ({ objectId, nativeId }));
}

it("keeps issued identifiers immutable when a native node id is reused", async () => {
  const [old] = await read(1, "frame");
  epoch = "second";
  const [current] = await read(1, "frame");
  expect(current).not.toBe(old);
  await expect(resolve(1, "frame", old!)).rejects.toThrow(/stale or unknown/);
  await expect(resolve(1, "frame", current!)).resolves.toEqual({
    objectId: "object-1", nativeId: 1,
  });
});

it("keeps issued references above native int32 identifiers even with an all-zero seed", async () => {
  const random = vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
    new Uint8Array(array!.buffer, array!.byteOffset, array!.byteLength).fill(0);
    return array;
  });
  try {
    vi.resetModules();
    api = await import("../src/tools/frame-references.js");
    const [ref] = await read(1, "frame");
    expect(ref).toBe(2 ** 40 + 1);
    await expect(resolve(1, "frame", ref!)).resolves.toMatchObject({ nativeId: 1 });
  } finally {
    random.mockRestore();
  }
});

it("isolates issued references by frame and tab", async () => {
  const [ref] = await read(1, "frame");
  await expect(resolve(2, "frame", ref!)).rejects.toThrow(/stale or unknown/);
  await expect(resolve(1, "other", ref!)).rejects.toThrow(/stale or unknown/);
  await expect(resolve(1, "frame", ref!)).resolves.toMatchObject({ nativeId: 1 });
});

it("evicts the oldest references after the per-frame limit", async () => {
  const refs = await read(1, "frame", 16_001);
  await expect(resolve(1, "frame", refs[0]!)).rejects.toThrow(/stale or unknown/);
  await expect(resolve(1, "frame", refs.at(-1)!))
    .resolves.toMatchObject({ nativeId: 16_001 });
});

it("evicts the oldest frame when the global node-reference limit is reached", async () => {
  const [old] = await read(1, "old", 16_000);
  const [middle] = await read(1, "middle", 16_000);
  const [current] = await read(1, "current");
  await expect(resolve(1, "old", old!)).rejects.toThrow(/stale or unknown/);
  await expect(resolve(1, "middle", middle!)).resolves.toMatchObject({ nativeId: 1 });
  await expect(resolve(1, "current", current!)).resolves.toMatchObject({ nativeId: 1 });
});

it("bounds per-tab frames and global frames independently", async () => {
  const [old] = await read(1, "old");
  for (let index = 0; index < 32; index++) await read(1, `frame-${index}`);
  await expect(resolve(1, "old", old!)).rejects.toThrow(/stale or unknown/);
  const [globalOld] = await read(2, "global-old");
  for (let index = 0; index < 128; index++) await read(index + 3, "frame");
  await expect(resolve(2, "global-old", globalOld!)).rejects.toThrow(/stale or unknown/);
});

it("does not register identifiers that were issued but not displayed", async () => {
  let hidden = 0;
  await api.withFrameRead(1, "frame", async (_scope, issue) => {
    hidden = issue(7);
    return { content: "truncated", references: [] };
  });
  await expect(resolve(1, "frame", hidden)).rejects.toThrow(/stale or unknown/);
});
