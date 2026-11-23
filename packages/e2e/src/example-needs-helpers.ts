import assert from "node:assert/strict";
import { z } from "zod";
import { Harness } from "./user-needs-harness.js";

export async function direct(
  h: Harness, tool: string, args: Record<string, unknown> = {},
) {
  try {
    const result = await h.client.request(tool, args);
    h.evidence.push({ tool, args, result });
    return result;
  } catch (error) {
    h.evidence.push({ tool, args, error: String(error) });
    throw error;
  }
}

export async function exec(
  h: Harness, code: string, args: Record<string, unknown> = {},
) {
  const result = await h.json("javascript_exec", {
    expectedOrigin: h.origin, allowUnsafe: true, code, ...args,
  });
  assert.equal(result.world, "MAIN");
  assert.equal(result.redacted, false);
  return result.value;
}

export function refs(content: unknown): number[] {
  return [...z.string().parse(content).matchAll(/\[ref_(\d+)\]/g)]
    .map(match => Number(match[1]));
}

export async function withTab(
  h: Harness, args: Record<string, unknown>,
  work: (tabId: number) => Promise<void>,
) {
  const tab = z.object({ tabId: z.number().int().positive() })
    .parse(await direct(h, "tabs_create", args));
  try {
    await work(tab.tabId);
  } finally {
    await direct(h, "tabs_close", { tabIds: [tab.tabId] });
  }
}

export async function events(h: Harness) {
  const inspected = await h.json("inspect_element", {
    backendNodeId: (await refsFor(h, { role: "status", name: "Events" }))[0],
  });
  return z.array(z.record(z.string(), z.unknown()))
    .parse(JSON.parse(z.string().parse(inspected.text)));
}

export async function refsFor(h: Harness, args: Record<string, unknown>) {
  return refs((await h.raw("find", args)).content);
}
