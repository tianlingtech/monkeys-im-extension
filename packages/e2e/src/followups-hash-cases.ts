import assert from "node:assert/strict";
import { z } from "zod";
import { followupBytes, followupDigest, type startFollowupsFixture }
  from "./followups-fixture.js";
import type { Case, Harness } from "./user-needs-harness.js";

type Fixture = Awaited<ReturnType<typeof startFollowupsFixture>>;
const Result = z.object({ status: z.number(), headers: z.record(z.string(),
  z.string()), method: z.string(), responseBodyFormat: z.literal("hashOnly"),
  bytesRead: z.number(), complete: z.boolean(), sha256: z.string().nullable(),
  termination: z.enum(["eof", "byte-limit", "timeout", "read-error"]),
}).strict();

async function request(h: Harness, args: Record<string, unknown>) {
  return Result.parse(await h.json("request", { expectedOrigin: h.origin,
    responseBodyFormat: "hashOnly", ...args }));
}

async function complete(h: Harness) {
  for (const size of [65_537, 3_300_123]) {
    const result = await request(h, { url: `/file?size=${size}`,
      maxBytes: size + 1, timeoutMs: 15_000 });
    assert.equal(result.bytesRead, size);
    assert.equal(result.sha256, followupDigest(followupBytes(size)));
    assert.equal(result.complete, true);
    assert.equal(result.termination, "eof");
    assert.equal(result.status, 200);
  }
  for (const method of ["GET", "HEAD"]) {
    const empty = await request(h, { url: "/empty", method });
    assert.equal(empty.bytesRead, 0);
    assert.equal(empty.sha256, followupDigest(Buffer.alloc(0)));
    assert.equal(empty.complete, true);
  }
  const range = await request(h, { url: "/range", maxBytes: 2000 });
  assert.equal(range.status, 206);
  assert.equal(range.bytesRead, 1000);
  assert.equal(range.sha256,
    followupDigest(followupBytes(3_300_123).subarray(7, 1007)));
  const maximum = await request(h, { url: "/file?size=257",
    maxBytes: 67_108_864 });
  assert.equal(maximum.sha256, followupDigest(followupBytes(257)));
}

async function bounds(h: Harness, fixture: Fixture) {
  for (const args of [{}, { maxBytes: 50_001 }]) {
    const limit = await request(h, { url: "/file?size=65537", ...args });
    assert.equal(limit.bytesRead, args.maxBytes ?? 20_000);
    assert.equal(limit.sha256, null);
    assert.equal(limit.complete, false);
    assert.equal(limit.termination, "byte-limit");
  }
  const exact = await request(h, { url: "/file?size=65537", maxBytes: 65_537 });
  assert.equal(exact.sha256, followupDigest(followupBytes(65_537)));
  assert.equal(exact.complete, true);
  const start = Date.now();
  const stalled = await request(h, { url: "/no-eof?id=hash-stall",
    maxBytes: 1024, timeoutMs: 300 });
  assert.equal(stalled.bytesRead, 1024);
  assert.equal(stalled.sha256, null);
  assert.equal(stalled.complete, false);
  assert.equal(stalled.termination, "timeout");
  assert.ok(Date.now() - start < 2500);
  const deadline = Date.now() + 2000;
  while (fixture.pending("hash-stall") && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(fixture.pending("hash-stall"), false);
  h.evidence.push({ fixtureAudit: fixture.audit() });
}

async function failure(h: Harness) {
  const value = await request(h, { url: "/disconnect", maxBytes: 10_000 });
  assert.equal(value.sha256, null);
  assert.equal(value.complete, false);
  assert.equal(value.termination, "read-error");
}

async function gates(h: Harness, fixture: Fixture) {
  const count = fixture.audit().filter(entry => entry.event === "request").length;
  for (const args of [{ maxBytes: 67_108_865 }, { prefixBytes: 1 },
    { timeoutMs: 15_001 }, { method: "POST" },
    { expectedOrigin: h.otherOrigin }, { url: `${h.otherOrigin}/file` }]) {
    await assert.rejects(request(h, { url: "/file", ...args }));
  }
  assert.equal(fixture.audit().filter(entry => entry.event === "request").length,
    count);
  const written = await request(h, { url: "/file?size=257", method: "POST",
    allowWrite: true, maxBytes: 300 });
  assert.equal(written.sha256, followupDigest(followupBytes(257)));
  const binary = await h.json("request", { url: "/file?size=257",
    expectedOrigin: h.origin, responseBodyFormat: "binary" });
  assert.equal(binary.sha256, followupDigest(followupBytes(257)));
  assert.equal(binary.prefixBytes, 0);
  assert.equal(binary.truncated, false);
  const text = await h.json("request", { url: "/file?size=257",
    expectedOrigin: h.origin });
  assert.equal(text.body, "");
  assert.ok(text.bodyOmitted);
  await h.screenshot("hash-only-fixture");
}

async function redirects(h: Harness, fixture: Fixture) {
  const before = fixture.audit().filter(entry => entry.event === "request").length;
  for (const status of [302, 307]) {
    for (const method of ["GET", "HEAD", "POST"]) {
      const value = await h.json("request", { expectedOrigin: h.origin,
        responseBodyFormat: "hashOnly", url: `/redirect${status}`, method,
        ...(method === "POST" ? { allowWrite: true } : {}),
      });
      assert.deepEqual(value, { code: "REDIRECT_NOT_FOLLOWED", status: null,
        location: null, redirectFollowed: false,
        detailsUnavailable: "opaque-redirect", method });
    }
  }
  const added = fixture.audit().filter(entry => entry.event === "request")
    .slice(before);
  assert.equal(added.length, 6);
  assert.ok(added.every(entry => entry.path.startsWith("/redirect")));
}

export function followupsHashCases(fixture: Fixture): readonly Case[] {
  return [
    { name: "hash-complete-empty-range", run: complete },
    { name: "hash-limit-exactcap-timeout", run: h => bounds(h, fixture) },
    { name: "hash-interrupted-stream", run: failure },
    { name: "hash-gates-compatibility", run: h => gates(h, fixture) },
    { name: "hash-redirects", run: h => redirects(h, fixture) },
  ];
}
