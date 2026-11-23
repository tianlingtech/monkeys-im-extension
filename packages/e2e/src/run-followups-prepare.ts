import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { followupBytes, followupDigest, startFollowupsFixture }
  from "./followups-fixture.js";

async function main() {
  const fixture = await startFollowupsFixture();
  const checks: string[] = [];
  const hashes: Record<string, string> = {};
  try {
    for (const size of [65_537, 3_300_123]) {
      const response = await fetch(`${fixture.origin}/file?size=${size}`);
      const actual = Buffer.from(await response.arrayBuffer());
      assert.equal(actual.length, size);
      assert.deepEqual(actual, followupBytes(size));
      hashes[String(size)] = followupDigest(actual);
    }
    checks.push("Known 65537-byte and 3300123-byte complete bodies");
    const range = await fetch(`${fixture.origin}/range`);
    assert.equal(range.status, 206);
    assert.deepEqual(Buffer.from(await range.arrayBuffer()),
      followupBytes(3_300_123).subarray(7, 1007));
    checks.push("206 represents only the specified 1000-byte range");
    for (const route of ["sse", "stream", "media", "no-eof"]) {
      const response = await fetch(`${fixture.origin}/${route}?id=${route}`);
      const reader = response.body!.getReader();
      const first = await reader.read();
      assert.equal(first.done, false);
      assert.ok(first.value!.length > 0);
      assert.equal(fixture.pending(route), true);
      fixture.release(route);
      assert.equal((await reader.read()).done, true);
    }
    checks.push("SSE/stream/media/no-EOF send bytes and retain open responses");
    const api = fetch(`${fixture.origin}/api?id=ordinary`);
    const deadline = Date.now() + 2000;
    while (!fixture.pending("ordinary") && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(fixture.pending("ordinary"));
    fixture.release("ordinary");
    assert.deepEqual(await (await api).json(), { complete: "ordinary" });
    checks.push("Ordinary API stays pending until explicit release");
    await assert.rejects(async () => {
      await (await fetch(`${fixture.origin}/disconnect`)).arrayBuffer();
    });
    checks.push("Partial body disconnect rejects complete-body read");
    assert.equal((await fetch(`${fixture.origin}/empty`)).status, 204);
    assert.equal((await fetch(`${fixture.origin}/file?size=-1`)).status, 400);
    assert.equal((await fetch(`${fixture.origin}/range?size=5`)).status, 416);
    checks.push("Empty body and invalid fixture inputs");
    const directory = ".e2e-test/runs/followups-preparation";
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/fixture-check.json`, JSON.stringify({
      status: "PASS", productAcceptance: false, checks, hashes,
      audit: fixture.audit(),
    }, null, 2));
    process.stdout.write(`Followups fixture PASS: ${checks.length} checks.\n`);
  } finally { await fixture.close(); }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
