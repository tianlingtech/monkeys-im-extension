import assert from "node:assert/strict";
import { z } from "zod";
import { type Case, type Harness } from "./user-needs-harness.js";

const AuditSchema = z.object({ writes: z.number(), requests: z.array(z.object({
  path: z.string(), method: z.string(), authenticated: z.boolean(),
})) });

async function audit(h: Harness, origin = h.origin) {
  const value = AuditSchema.parse(await (await fetch(`${origin}/api/audit`)).json());
  h.evidence.push({ serverAudit: origin, value });
  return value;
}

async function request(h: Harness, args: Record<string, unknown>) {
  return await h.json("request", { expectedOrigin: h.origin, ...args });
}

async function session(h: Harness) {
  const result = await request(h, { url: "/api/session" });
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(z.string().parse(result.body)), { authenticated: true });
  const head = await request(h, { url: "/api/head", method: "HEAD" });
  assert.equal(head.status, 204);
  assert.equal(head.body, "");
}

async function writes(h: Harness) {
  const before = await audit(h);
  const args = { url: "/api/write", method: "POST", contentType: "application/json" };
  await assert.rejects(request(h, { ...args, body: '{"value":"new"}' }), /TOOL_ERROR/);
  assert.deepEqual(await audit(h), before);
  const invalid = await request(h, { ...args, allowWrite: true, body: "{}" });
  assert.equal(invalid.status, 422);
  assert.equal((await audit(h)).writes, before.writes);
  const valid = await request(h, {
    ...args, allowWrite: true, body: '{"value":"acceptance"}',
  });
  assert.equal(valid.status, 200);
  assert.equal((await audit(h)).writes, before.writes + 1);
}

async function origins(h: Harness) {
  const before = await audit(h);
  const other = await audit(h, h.otherOrigin);
  for (const args of [
    { url: `${h.otherOrigin}/api/session` },
    { url: "/api/session", expectedOrigin: h.otherOrigin },
    { url: h.origin.replace("http://", "http://user:pass@") + "/api/session" },
    { url: "/api/session", headers: { Authorization: "fixture-sentinel" } },
  ]) await assert.rejects(request(h, args), /TOOL_ERROR|ORIGIN/);
  assert.deepEqual(await audit(h), before);
  assert.deepEqual(await audit(h, h.otherOrigin), other);
  for (const url of ["/api/redirect", "/api/cross-redirect"]) {
    assert.equal((await request(h, { url })).code, "REDIRECT_NOT_FOLLOWED");
  }
  const after = await audit(h);
  assert.equal(after.requests.length, before.requests.length + 2);
  assert.deepEqual(after.requests.slice(-2).map((item) => item.path),
    ["/api/redirect", "/api/cross-redirect"]);
}

async function bounds(h: Harness) {
  const large = await request(h, { url: "/api/large", maxBytes: 100 });
  assert.equal(large.bytesRead, 100);
  assert.equal(large.truncated, true);
  assert.equal(z.string().parse(large.body).length, 100);
  const started = Date.now();
  await assert.rejects(request(h, {
    url: "/api/slow?delay=1000", timeoutMs: 100,
  }), /REQUEST_TIMEOUT/);
  assert.ok(Date.now() - started < 2000);
  const before = await audit(h);
  await assert.rejects(request(h, { url: "/api/disconnect", method: "POST",
    allowWrite: true, timeoutMs: 1000 }), /REQUEST_FAILED/);
  const after = await audit(h);
  assert.equal(after.requests.length, before.requests.length + 1);
  const redacted = await request(h, { url: "/api/redact" });
  assert.equal(redacted.redacted, true);
  assert.equal(redacted.redactionScope, "known-credentials-only");
  assert.doesNotMatch(JSON.stringify(redacted), /fixture-.*-secret/);
  assert.match(z.string().parse(redacted.body), /visible sentinel/);
}

async function exactStream(h: Harness) {
  const start = Date.now();
  const result = await request(h, {
    url: "/api/exact-stream", maxBytes: 100, timeoutMs: 500,
  });
  assert.equal(result.bytesRead, 100);
  assert.equal(result.body, "E".repeat(100));
  assert.equal(result.truncated, true);
  assert.ok(Date.now() - start < 1000);
}

export const requestCases: Case[] = [
  { name: "request-session", run: session },
  { name: "request-writes", run: writes },
  { name: "request-origins", run: origins },
  { name: "request-bounds", run: bounds },
  { name: "request-exact-stream", run: exactStream },
];
