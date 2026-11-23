import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { startAgentActivityFixture } from "./agent-activity-fixture.js";

async function main() {
  const fixture = await startAgentActivityFixture();
  const checks: string[] = [];
  try {
    for (const theme of ["light", "dark"]) {
      const page = await (await fetch(`${fixture.origin}/?theme=${theme}`)).text();
      assert.match(page, /id="edge-top"/);
      assert.match(page, /id="edit"/);
      assert.match(page, /window.activityFixtureReady/);
      assert.doesNotMatch(page, /MIE 正在操作|MIE 刚刚操作|data-mie-overlay/);
    }
    checks.push("Both themes expose input targets without fake product overlay.");
    assert.equal((await fetch(`${fixture.origin}/frame`)).status, 200);
    checks.push("Frame document served.");
    for (const path of ["/?theme=orange", "/?unexpected=1", "/hold?id=INVALID"]) {
      assert.equal((await fetch(fixture.origin + path)).status, 400);
    }
    assert.equal((await fetch(`${fixture.origin}/missing`)).status, 404);
    checks.push("Invalid query and route inputs rejected.");
    const document = await fetch(`${fixture.origin}/held-document?id=document`);
    const reader = document.body!.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.match(Buffer.from(first.value!).toString(), /Navigation body available/);
    assert.equal(fixture.pending("document"), true);
    fixture.release("document");
    while (!(await reader.read()).done) {}
    checks.push("Navigation HTML arrives while the HTTP response stays open.");
    const pending = fetch(`${fixture.origin}/hold?id=request`);
    const deadline = Date.now() + 2000;
    while (!fixture.pending("request") && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(fixture.pending("request"));
    fixture.release("request");
    assert.deepEqual(await (await pending).json(), { complete: "request" });
    checks.push("Held request completes only after explicit release.");
    const directory = ".e2e-test/runs/agent-activity-preparation";
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/fixture-check.json`, JSON.stringify({
      status: "PASS", browserStarted: false, productAcceptance: false,
      checks, audit: fixture.audit(), at: new Date().toISOString(),
    }, null, 2));
    process.stdout.write(`Agent activity fixture: ${checks.length} checks PASS.\n`);
  } finally { await fixture.close(); }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
