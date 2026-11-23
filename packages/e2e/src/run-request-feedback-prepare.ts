import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { binary, digest, startRequestFeedbackFixture }
  from "./request-feedback-fixture.js";

async function main() {
  const fixture = await startRequestFeedbackFixture();
  const other = await startRequestFeedbackFixture();
  fixture.target(other.origin);
  const checks: string[] = [];
  try {
    const data = await (await fetch(`${fixture.origin}/binary`)).arrayBuffer();
    assert.deepEqual(Buffer.from(data), binary);
    checks.push("256 bytes and independent SHA-256 oracle");
    for (const status of [302, 307]) {
      const url = `${fixture.origin}/redirect?status=${status}&cross=yes`;
      const response = await fetch(url, { method: "POST", redirect: "manual" });
      assert.equal(response.status, status);
      assert.equal(response.headers.get("location"), `${other.origin}/target`);
    }
    checks.push("302/307 endpoints and cross-origin target");
    assert.deepEqual(await (await fetch(`${other.origin}/audit`)).json(),
      { requests: [] });
    checks.push("cross-origin target not followed by fixture self-check");
    const response = await fetch(`${fixture.origin}/exact`);
    const reader = response.body!.getReader();
    const start = Date.now();
    const first = await reader.read();
    assert.equal(first.value?.length, 100);
    assert.equal(first.done, false);
    await reader.cancel();
    assert.ok(Date.now() - start < 500);
    checks.push("exact 100 bytes before delayed EOF");
    const directory = ".e2e-test/runs/request-feedback-preparation";
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/fixture-check.json`, JSON.stringify({
      status: "PASS", productAcceptance: false, checks,
      expectedSha256: digest(binary),
    }, null, 2));
    process.stdout.write(`Fixture preparation PASS: ${checks.length} checks.\n`);
  } finally { await Promise.all([fixture.close(), other.close()]); }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
