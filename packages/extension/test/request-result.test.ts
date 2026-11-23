import { createHash } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { createChromeMock } from "./chrome-mock.js";

beforeEach(() => { vi.resetModules(); vi.stubGlobal("chrome", createChromeMock()); });

it("returns an explicit redirect outcome without invented status or Location", async () => {
  const { formatRequestResult } = await import("../src/tools/same-origin-request.js");
  const result = await formatRequestResult({ code: "REDIRECT_NOT_FOLLOWED",
    status: null, location: null, redirectFollowed: false }, { method: "GET" });
  expect(JSON.parse(result.content)).toEqual({ code: "REDIRECT_NOT_FOLLOWED",
    status: null, location: null, redirectFollowed: false,
    detailsUnavailable: "opaque-redirect", method: "GET" });
});

it("hashes only complete binary responses and never returns internal encoding", async () => {
  const { formatRequestResult } = await import("../src/tools/same-origin-request.js");
  const bytes = Buffer.from([0, 255, 137, 80, 78, 71, 13, 10]);
  const raw = { status: 206, headers: {}, responseBodyFormat: "binary",
    encoded: bytes.toString("base64"), bytesRead: bytes.length, truncated: false };
  const complete = JSON.parse((await formatRequestResult(raw,
    { method: "GET", prefixBytes: 4 })).content);
  expect(complete).toMatchObject({ sha256: createHash("sha256").update(bytes).digest("hex"),
    prefixHex: "00ff8950", prefixBytes: 4, bytesRead: 8, truncated: false });
  expect(complete).not.toHaveProperty("encoded");
  expect(complete).not.toHaveProperty("body");
  const truncated = JSON.parse((await formatRequestResult({ ...raw, truncated: true },
    { method: "GET" })).content);
  expect(truncated).toMatchObject({ sha256: null, prefixHex: "", prefixBytes: 0 });
  await expect(formatRequestResult({ ...raw, bytesRead: 7 }, { method: "GET" }))
    .rejects.toThrow("length is inconsistent");
});

it("keeps text JSON redaction and differentiates read and write failure messages", async () => {
  const { formatRequestResult } = await import("../src/tools/same-origin-request.js");
  const raw = { status: 200, headers: { "content-type": "application/json" },
    body: '{"token":"private-token","value":42}', bytesRead: 40, truncated: false };
  const result = JSON.parse((await formatRequestResult(raw, { method: "GET" })).content);
  expect(result.body).not.toContain("private-token");
  expect(result.redacted).toBe(true);
  for (const error of ["REQUEST_FAILED", "REQUEST_TIMEOUT"]) {
    for (const method of ["GET", "HEAD"]) {
      await expect(formatRequestResult({ error }, { method })).rejects
        .toThrow(error === "REQUEST_TIMEOUT" ? "Request timed out." : "no usable response");
      await expect(formatRequestResult({ error }, { method })).rejects
        .not.toThrow("server may have received");
    }
    await expect(formatRequestResult({ error }, { method: "POST" })).rejects
      .toThrow("server may have received the write request");
  }
  await expect(formatRequestResult({ error: "ORIGIN_MISMATCH" }, { method: "POST" }))
    .rejects.toThrow(/^ORIGIN_MISMATCH\.$/);
});
