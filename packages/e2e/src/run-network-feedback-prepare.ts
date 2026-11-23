import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { startNetworkFeedbackFixture } from "./network-feedback-fixture.js";

async function main() {
  const fixture = await startNetworkFeedbackFixture();
  const checks: string[] = [];
  const pending = async (id: string) => {
    const deadline = Date.now() + 2000;
    while (!fixture.pending(id) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(fixture.pending(id), `Held request not received: ${id}.`);
  };
  try {
    for (const route of ["/", "/frame"]) {
      const page = await fetch(fixture.origin + route);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /window.networkFixture/);
    }
    checks.push("Main and frame pages expose the fixture controls.");
    for (const [route, status] of [["/unknown", 404], ["/done?bad=1", 400],
      ["/hold?id=INVALID", 400], ["/done?pad=" + "x".repeat(4097), 400]] as const) {
      assert.equal((await fetch(fixture.origin + route)).status, status);
    }
    checks.push("Invalid routes and boundary inputs are rejected.");
    assert.equal(await (await fetch(`${fixture.origin}/done`)).text(), "complete");
    checks.push("Finite response is consumed completely.");
    const long = fetch(`${fixture.origin}/hold?id=long&pad=${"x".repeat(1200)}`);
    await pending("long");
    assert.ok(fixture.audit().find(row => row.id === "long")!.url.length > 512);
    fixture.release("long");
    assert.equal(await (await long).text(), "complete");
    checks.push("Long URL remains held until explicit completion.");
    const redirect = fetch(`${fixture.origin}/redirect?id=redirect-old`);
    await pending("redirect-old");
    fixture.release("redirect-old", "/hold?id=redirect-new");
    await pending("redirect-new");
    fixture.release("redirect-new");
    const response = await redirect;
    assert.equal(response.redirected, true);
    assert.ok(response.url.endsWith("/hold?id=redirect-new"));
    assert.equal(await response.text(), "complete");
    checks.push("Redirect advances to a separately held hop.");
    for (const route of ["stream", "sse"]) {
      const response = await fetch(`${fixture.origin}/${route}?id=${route}`);
      const reader = response.body!.getReader();
      assert.equal((await reader.read()).done, false);
      assert.equal(fixture.pending(route), true);
      fixture.release(route);
      while (!(await reader.read()).done) {}
    }
    checks.push("Stream and SSE send a prefix and retain an open body.");
    await assert.rejects(async () => {
      await (await fetch(`${fixture.origin}/fail?id=partial`)).text();
    });
    assert.equal(fixture.audit().filter(row => row.id === "partial"
      && row.event === "request").length, 1);
    checks.push("Partial-response disconnect rejects without pre-header retry.");
    const directory = ".e2e-test/runs/network-feedback-preparation";
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/fixture-check.json`, JSON.stringify({
      status: "PASS", productAcceptance: false, browserStarted: false,
      checks, audit: fixture.audit(), at: new Date().toISOString(),
    }, null, 2));
    process.stdout.write(`Network fixture preparation: ${checks.length} PASS.\n`);
  } finally { await fixture.close(); }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
