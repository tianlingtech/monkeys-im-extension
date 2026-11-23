import assert from "node:assert/strict";
import { runExampleNeedsCases } from "./example-needs-runner.js";
import type { Harness } from "./user-needs-harness.js";

async function outputDiagnostics(h: Harness) {
  const args = { allowUnsafe: true, expectedOrigin: h.origin, maxChars: 1000 };
  const code = 'window.outputProbeRuns = (window.outputProbeRuns || 0) + 1; ' +
    'return "private-marker" + "😀".repeat(600);';
  await assert.rejects(h.raw("javascript_exec", { ...args, code,
    untilTruthyMs: 5000 }), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /TOOL_ERROR: OUTPUT_TOO_LARGE/);
    assert.match(error.message, /"effectiveMaxChars":1000/);
    assert.match(error.message, /"actualSerializedChars":1216/);
    assert.match(error.message, /UTF-16 code units/);
    assert.match(error.message, /Return selected fields/);
    assert.match(error.message, /Side effects are not rolled back/);
    assert.doesNotMatch(error.message, /private-marker/);
    return true;
  });
  const count = await h.json("javascript_exec", { ...args,
    code: "return window.outputProbeRuns;" });
  assert.equal(count.value, 1);
  const exact = await h.json("javascript_exec", { ...args,
    code: 'return "x".repeat(998);' });
  assert.equal(JSON.stringify(exact.value).length, 1000);
}

async function limits(h: Harness) {
  for (const tool of ["read_network_requests", "read_console_messages"]) {
    await assert.rejects(h.raw(tool, { limit: 201 }), /200/);
    await h.json(tool, { limit: 200 });
  }
}

runExampleNeedsCases([
  { name: "output-size-diagnostics", run: outputDiagnostics },
  { name: "observation-limit-boundaries", run: limits },
]).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : error}\n`);
  process.exitCode = 1;
});
