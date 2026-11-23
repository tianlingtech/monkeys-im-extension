import assert from "node:assert/strict";
import { exec } from "./example-needs-helpers.js";
import type { Case, Harness } from "./user-needs-harness.js";

async function scriptValues(h: Harness) {
  const result = await exec(h, `
    return {
      main: window.exampleMainWorld,
      form: Object.fromEntries(new FormData(document.querySelector('form'))),
      local: localStorage.getItem('example-fixture-local'),
      session: sessionStorage.getItem('example-fixture-session'),
      fetched: await (await fetch('/api/bootstrap')).json()
    };
  `);
  assert.deepEqual(result, {
    main: "main-world-sentinel",
    form: { displayName: "Synthetic Ada", fixtureValue: "synthetic-only" },
    local: "synthetic-local-value", session: "synthetic-session-value",
    fetched: { initialized: true },
  });
  assert.equal(await exec(h, "return undefined;"), null);
  await h.screenshot("javascript-form");
}

async function scriptHooks(h: Harness) {
  assert.deepEqual(await exec(h, `
    const original = Storage.prototype.setItem;
    const clipboard = navigator.clipboard;
    const descriptor = Object.getOwnPropertyDescriptor(clipboard, 'writeText');
    window.exampleHooks = { original, descriptor };
    window.exampleCalls = [];
    Storage.prototype.setItem = function(key, value) {
      window.exampleCalls.push(['storage', key]);
      return original.call(this, key, value);
    };
    Object.defineProperty(clipboard, 'writeText', {
      configurable: true, value: async (text) => {
        window.exampleCalls.push(['clipboard', text]);
      }
    });
    localStorage.setItem('example-hook-value', 'synthetic');
    await clipboard.writeText('synthetic-clipboard-no-system-write');
    return window.exampleCalls;
  `), [["storage", "example-hook-value"],
    ["clipboard", "synthetic-clipboard-no-system-write"]]);
  assert.equal(await exec(h, `
    const { original, descriptor } = window.exampleHooks;
    Storage.prototype.setItem = original;
    if (descriptor) Object.defineProperty(navigator.clipboard, 'writeText', descriptor);
    else delete navigator.clipboard.writeText;
    localStorage.removeItem('example-hook-value');
    const restored = Storage.prototype.setItem === original;
    delete window.exampleHooks;
    return restored;
  `), true);
}

async function scriptGates(h: Harness) {
  const args = { expectedOrigin: h.origin, allowUnsafe: true, code: "return 1;" };
  await assert.rejects(h.raw("javascript_exec", { ...args, allowUnsafe: false }));
  await assert.rejects(h.raw("javascript_exec", {
    expectedOrigin: h.origin, code: "return 1;",
  }));
  await assert.rejects(h.raw("javascript_exec", {
    allowUnsafe: true, code: "return 1;",
  }));
  await assert.rejects(h.raw("javascript_exec", {
    ...args, expectedOrigin: h.otherOrigin,
    code: "window.exampleShouldNotRun = true; return 1;",
  }), /ORIGIN_MISMATCH/);
  assert.equal(await exec(h, "return window.exampleShouldNotRun === undefined;"),
    true);
  await assert.rejects(exec(h, "throw new Error('synthetic failure');"));
  await assert.rejects(exec(h, "return 'x'.repeat(100);", { maxChars: 10 }),
    /OUTPUT_TOO_LARGE/);
  await assert.rejects(exec(h, "const a = {}; a.self = a; return a;"));
  await assert.rejects(exec(h, "return 1;", { timeoutMs: 15001 }));
  await assert.rejects(exec(h, "return 1;", { maxChars: 50001 }));
}

async function scriptTimeout(h: Harness) {
  const start = Date.now();
  await assert.rejects(exec(h, `
    window.exampleInvocationCount = (window.exampleInvocationCount || 0) + 1;
    await new Promise(resolve => setTimeout(resolve, 1000));
    return 1;
  `, { timeoutMs: 100 }));
  assert.ok(Date.now() - start < 3000);
  assert.equal(await exec(h, "return window.exampleInvocationCount;"), 1);
  await h.raw("navigate", { url: h.otherOrigin });
  await assert.rejects(exec(h, "return 1;"), /ORIGIN_MISMATCH/);
  await h.raw("navigate", { url: "about:blank" });
  await assert.rejects(exec(h, "return 1;"), /ORIGIN_MISMATCH/);
}

export const scriptCases: readonly Case[] = [
  { name: "script-main-world", run: scriptValues },
  { name: "script-hooks", run: scriptHooks },
  { name: "script-gates", run: scriptGates },
  { name: "script-timeout-navigation", run: scriptTimeout },
];
