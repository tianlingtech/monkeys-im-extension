import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { binaryBody, binarySha256,
  startExampleNeedsFixture } from "./example-needs-fixture.js";

async function verifyHttp(origin: string) {
  const checks: string[] = [];
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /EXAMPLE_INITIAL_INLINE/);
  const script = await fetch(`${origin}/fixture.js`);
  assert.match(await script.text(), /index <= 24/);
  checks.push("fixture page and script served");
  const bootstrap = await fetch(`${origin}/api/bootstrap`);
  assert.deepEqual(await bootstrap.json(), { initialized: true });
  checks.push("first-load request endpoint");
  const binary = Buffer.from(await (await fetch(`${origin}/api/binary`))
    .arrayBuffer());
  assert.deepEqual(binary, binaryBody);
  assert.equal(createHash("sha256").update(binary).digest("hex"), binarySha256);
  checks.push("256 binary bytes and independent SHA-256 oracle");
  const large = await fetch(`${origin}/api/binary-large`);
  assert.equal((await large.arrayBuffer()).byteLength, 2 * 1024 * 1024);
  checks.push("large binary body for bounded summary checks");
  const start = Date.now();
  const slow = await fetch(`${origin}/api/slow?delay=100`);
  assert.equal(slow.status, 200);
  assert.ok(Date.now() - start >= 90);
  assert.equal((await fetch(`${origin}/api/slow?delay=6000`)).status, 400);
  assert.equal((await fetch(`${origin}/missing`)).status, 404);
  checks.push("delayed completion and invalid input");
  const audit = z.object({ audit: z.array(z.object({
    path: z.string(), method: z.string(),
  }).strict()) }).parse(await (await fetch(`${origin}/api/audit`)).json());
  assert.ok(audit.audit.some(entry => entry.path === "/api/bootstrap"));
  checks.push("server-side request audit");
  return checks;
}

async function main() {
  const directory = ".e2e-test/runs/example-needs-preparation";
  await mkdir(directory, { recursive: true });
  const fixture = await startExampleNeedsFixture();
  try {
    const checks = await verifyHttp(fixture.origin);
    await writeFile(`${directory}/fixture-check.json`, JSON.stringify({
      status: "PASS", productAcceptance: false, checks,
      binary: { bytes: binaryBody.byteLength, sha256: binarySha256 },
      acceptanceStatus: "BLOCKED: awaiting frozen build",
      timestamp: new Date().toISOString(),
    }, null, 2));
    process.stdout.write(`Fixture preparation PASS: ${checks.length} checks.\n`);
  } finally {
    await fixture.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
