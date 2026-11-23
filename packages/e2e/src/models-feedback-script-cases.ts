import assert from "node:assert/strict";
import { z } from "zod";
import { exec } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";

const Detail = z.object({ name: z.string().max(128), message: z.string().max(2000),
  stack: z.string().max(4000),
  truncated: z.boolean(), extractionFailed: z.boolean() });

async function scriptFailure(h: Harness, code: string) {
  let caught: unknown;
  try { await exec(h, code); }
  catch (error) { caught = error; }
  assert.ok(caught instanceof Error, "Script must reject with diagnostic error.");
  assert.match(caught.message, /TOOL_ERROR.*SCRIPT_FAILED/s);
  assert.match(caught.message, /Side effects are not rolled back/);
  const start = caught.message.indexOf("{");
  const end = caught.message.lastIndexOf("}");
  assert.ok(start >= 0 && end > start, "Missing JSON exception details.");
  const detail = Detail.parse(JSON.parse(caught.message.slice(start, end + 1)));
  h.evidence.push({ scriptError: caught.message, detail });
  assert.ok(caught.message.length < 16_000, "Exception details must be bounded.");
  return detail;
}

async function standard(h: Harness) {
  for (const code of ["throw new TypeError('MODELS_SYNC');",
    "await Promise.reject(new TypeError('MODELS_ASYNC'));",
    "const invalid = ;"]) {
    const detail = await scriptFailure(h, code);
    assert.ok(detail.message.length > 0);
    assert.match(detail.name, /TypeError|SyntaxError/);
  }
  await scriptFailure(h, "window.modelsSideEffect = 1; throw new Error('after');");
  assert.equal(await exec(h, "return window.modelsSideEffect;"), 1);
}

async function hostile(h: Harness) {
  for (const code of ["throw 'MODELS_STRING';", "throw null;",
    "const value = {}; value.self = value; throw value;",
    `throw Object.defineProperties({}, {
      name: { get() { throw new Error('name getter'); } },
      message: { get() { throw new Error('message getter'); } },
      stack: { get() { throw new Error('stack getter'); } }
    });`]) {
    await scriptFailure(h, code);
  }
  const detail = await scriptFailure(h, "throw new Error('x'.repeat(50000));");
  assert.equal(detail.truncated, true);
}

async function gates(h: Harness) {
  await assert.rejects(exec(h, "window.modelsWrongOrigin = true; return 1;", {
    expectedOrigin: "http://127.0.0.1:1",
  }), /ORIGIN_MISMATCH/);
  assert.equal(await exec(h, "return window.modelsWrongOrigin === undefined;"), true);
  await assert.rejects(exec(h, `window.modelsTimeoutCount =
    (window.modelsTimeoutCount || 0) + 1;
    await new Promise(resolve => setTimeout(resolve, 1500)); return 1;`,
  { timeoutMs: 100 }), /TIMEOUT|timed out/i);
  assert.equal(await exec(h, "return window.modelsTimeoutCount;"), 1);
}

export const modelsScriptCases: readonly Case[] = [
  { name: "script-sync-async-syntax", run: standard },
  { name: "script-non-error-and-bounds", run: hostile },
  { name: "script-origin-timeout", run: gates },
];
