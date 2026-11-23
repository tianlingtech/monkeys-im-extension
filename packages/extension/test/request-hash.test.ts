import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { create } from "../src/tools/request-hash-runtime.js";
import { readHashResponse } from "../src/tools/request-hash-page.js";
import { RequestInputSchema } from "@mie/tool-defs/schemas";
import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => { vi.resetModules(); vi.stubGlobal("chrome", createChromeMock()); });
const signal = () => new AbortController().signal;
const expectedHash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

it("incrementally hashes large arbitrary chunks and an exact-limit EOF", async () => {
  const bytes = Uint8Array.from({ length: 3_300_123 }, (_, index) => index % 251);
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    for (let offset = 0; offset < bytes.length; offset += 997) {
      controller.enqueue(bytes.slice(offset, offset + 997));
    }
    controller.close();
  } });
  const result = await readHashResponse(new Response(body), bytes.length, signal(), create);
  expect(result).toMatchObject({ bytesRead: bytes.length, complete: true,
    termination: "eof", sha256: expectedHash(bytes) });
  expect(result).not.toHaveProperty("body");
  expect(result).not.toHaveProperty("encoded");
  expect(result).not.toHaveProperty("prefixHex");
});

it("hashes empty and ranged responses without claiming an entire resource", async () => {
  const empty = await readHashResponse(new Response(null, { status: 204 }), 10,
    signal(), create);
  expect(empty).toMatchObject({ status: 204, bytesRead: 0, complete: true,
    sha256: expectedHash(new Uint8Array()) });
  const range = new Uint8Array([1, 2, 3]);
  expect(await readHashResponse(new Response(range, { status: 206 }), 10,
    signal(), create)).toMatchObject({ status: 206, bytesRead: 3,
    sha256: expectedHash(range) });
});

it("cancels at the byte limit and never exposes a partial hash", async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(new Uint8Array(101));
  }, cancel });
  expect(await readHashResponse(new Response(body), 100, signal(), create))
    .toMatchObject({ bytesRead: 100, complete: false, sha256: null,
      termination: "byte-limit" });
  expect(cancel).toHaveBeenCalledOnce();
});

it.each([false, true])("distinguishes stream error from abort: %s", async (abort) => {
  const controller = new AbortController();
  let sent = false;
  const body = new ReadableStream({ pull(stream) {
    if (!sent) { sent = true; stream.enqueue(new Uint8Array(16)); return; }
    if (abort) controller.abort();
    stream.error(new Error("Disconnected."));
  } });
  expect(await readHashResponse(new Response(body), 16, controller.signal, create))
    .toMatchObject({ bytesRead: 16, complete: false, sha256: null,
      termination: abort ? "timeout" : "read-error" });
});

it("retains the small cap for text/binary and rejects hash prefixes", () => {
  const base = { tabId: 1, expectedOrigin: "https://example.test", url: "/file" };
  expect(RequestInputSchema.parse({ ...base, responseBodyFormat: "hashOnly",
    maxBytes: 64 * 1024 * 1024 }).maxBytes).toBe(64 * 1024 * 1024);
  for (const patch of [{ maxBytes: 50_001 },
    { responseBodyFormat: "binary", maxBytes: 50_001 },
    { responseBodyFormat: "hashOnly", maxBytes: 64 * 1024 * 1024 + 1 },
    { responseBodyFormat: "hashOnly", prefixBytes: 0 }]) {
    expect(RequestInputSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  }
});

it("validates complete/sha/termination agreement at the extension boundary", async () => {
  const { formatRequestResult } = await import("../src/tools/same-origin-request.js");
  const raw = { status: 200, headers: {}, bytesRead: 10, complete: false,
    sha256: null, termination: "byte-limit", responseBodyFormat: "hashOnly" };
  expect(JSON.parse((await formatRequestResult(raw, { method: "GET" })).content))
    .toEqual({ ...raw, method: "GET" });
  for (const patch of [{ sha256: "a".repeat(64) }, { complete: true },
    { termination: "eof" }, { body: "private" }]) {
    await expect(formatRequestResult({ ...raw, ...patch }, { method: "GET" }))
      .rejects.toThrow();
  }
});
