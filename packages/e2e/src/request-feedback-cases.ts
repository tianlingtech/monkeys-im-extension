import assert from "node:assert/strict";
import { z } from "zod";
import { binary, digest } from "./request-feedback-fixture.js";
import type { Case, Harness } from "./user-needs-harness.js";

const Audit = z.object({ requests: z.array(z.object({
  path: z.string(), method: z.string(), query: z.string(), at: z.number(),
})) });
const request = (h: Harness, args: Record<string, unknown>) =>
  h.json("request", { expectedOrigin: h.origin, ...args });

async function audit(h: Harness, origin = h.origin) {
  const response = await fetch(`${origin}/audit`);
  assert.equal(response.status, 200);
  const value = Audit.parse(await response.json());
  h.evidence.push({ audit: origin, value });
  return value.requests;
}

async function errorOf(work: Promise<unknown>): Promise<string> {
  try { await work; } catch (error) { return String(error); }
  throw new Error("Expected request rejection.");
}

async function redirects(h: Harness, cross: boolean) {
  const before = await audit(h);
  const other = await audit(h, h.otherOrigin);
  for (const status of [302, 307]) {
    for (const method of ["GET", "HEAD", "POST"]) {
      const value = await request(h, {
        url: `/redirect?status=${status}&cross=${cross ? "yes" : "no"}`,
        method, ...(method === "POST" ? { allowWrite: true } : {}),
      });
      assert.deepEqual(value, { code: "REDIRECT_NOT_FOLLOWED", status: null,
        location: null, redirectFollowed: false,
        detailsUnavailable: "opaque-redirect", method });
    }
  }
  const added = (await audit(h)).slice(before.length);
  assert.equal(added.length, 6);
  assert.ok(added.every(entry => entry.path === "/redirect"));
  assert.equal(added.filter(entry => entry.method === "POST").length, 2);
  assert.deepEqual(await audit(h, h.otherOrigin), other);
}

async function failures(h: Harness, method: string) {
  const before = await audit(h);
  for (const [url, code] of [["/disconnect", "REQUEST_FAILED"],
    ["/slow", "REQUEST_TIMEOUT"]]) {
    const start = Date.now();
    const error = await errorOf(request(h, { url, method, timeoutMs: 150,
      ...(method === "POST" ? { allowWrite: true } : {}) }));
    assert.match(error, new RegExp(code!));
    if (method === "POST") assert.match(error, /server may have received/i);
    else assert.doesNotMatch(error, /server may have received/i);
    assert.ok(Date.now() - start < 2500);
  }
  const added = (await audit(h)).slice(before.length);
  assert.equal(added.length, 2);
  assert.ok(added.every(entry => entry.method === method));
}

async function binaryFull(h: Harness) {
  const args = { url: "/binary", responseBodyFormat: "binary" };
  const value = await request(h, args);
  assert.equal(value.bytesRead, 256);
  assert.equal(value.sha256, digest(binary));
  assert.equal(value.truncated, false);
  assert.equal(value.prefixBytes, 0);
  assert.equal(value.prefixHex, "");
  assert.equal(value.responseBodyFormat, "binary");
  assert.equal(value.redactionScope, "headers-only; binary-prefix-not-redacted");
  assert.equal("body" in value, false);
  assert.equal("base64" in value, false);
  for (const prefixBytes of [1, 16, 256]) {
    const prefix = await request(h, { ...args, prefixBytes });
    assert.equal(prefix.prefixHex, binary.subarray(0, prefixBytes).toString("hex"));
    assert.equal(prefix.prefixBytes, prefixBytes);
    assert.equal(prefix.sha256, digest(binary));
  }
  for (const method of ["GET", "HEAD"]) {
    const empty = await request(h, { url: "/empty", method,
      responseBodyFormat: "binary", prefixBytes: 256 });
    assert.equal(empty.bytesRead, 0);
    assert.equal(empty.sha256, digest(Buffer.alloc(0)));
    assert.equal(empty.truncated, false);
    assert.equal(empty.prefixHex, "");
    assert.equal(empty.prefixBytes, 0);
  }
}

async function binaryBounds(h: Harness) {
  for (const [url, maxBytes] of [["/binary", 100], ["/binary", 256],
    ["/large", 50000]] as const) {
    const value = await request(h, { url, maxBytes,
      responseBodyFormat: "binary", prefixBytes: 256 });
    assert.equal(value.bytesRead, maxBytes);
    assert.equal(value.sha256, null);
    assert.equal(value.truncated, true);
    assert.equal(value.prefixBytes, Math.min(maxBytes, 256));
  }
  const start = Date.now();
  const exact = await request(h, { url: "/exact", maxBytes: 100, timeoutMs: 400,
    responseBodyFormat: "binary" });
  assert.equal(exact.bytesRead, 100);
  assert.equal(exact.sha256, null);
  assert.equal(exact.truncated, true);
  assert.ok(Date.now() - start < 1000);
  await assert.rejects(request(h, { url: "/slow", responseBodyFormat: "binary",
    timeoutMs: 100 }), /REQUEST_TIMEOUT/);
}

async function compatibility(h: Harness) {
  const text = await request(h, { url: "/binary" });
  assert.ok(text.bodyOmitted);
  assert.equal(text.body, "");
  assert.equal("prefixHex" in text, false);
  const json = await request(h, { url: "/json" });
  assert.match(z.string().parse(json.body), /ordinary sentinel/);
  assert.doesNotMatch(JSON.stringify(json), /synthetic-(token|pass)-secret/);
  assert.equal(json.redacted, true);
  const before = await audit(h);
  for (const invalid of [{ prefixBytes: 1 }, { responseBodyFormat: "binary",
    prefixBytes: 257 }, { responseBodyFormat: "binary", maxBytes: 50001 }]) {
    await assert.rejects(request(h, { url: "/binary", ...invalid }));
  }
  await assert.rejects(request(h, { url: "/target", method: "POST" }));
  assert.deepEqual(await audit(h), before);
  await h.screenshot("request-feedback-fixture");
}

export const feedbackCases: readonly Case[] = [
  { name: "redirect-same", run: h => redirects(h, false) },
  { name: "redirect-cross", run: h => redirects(h, true) },
  ...["GET", "HEAD", "POST"].map(method => ({
    name: `failures-${method.toLowerCase()}`, run: (h: Harness) => failures(h, method),
  })),
  { name: "binary-full-empty-prefix", run: binaryFull },
  { name: "binary-bounds-exact", run: binaryBounds },
  { name: "text-json-compatibility-gates", run: compatibility },
];
