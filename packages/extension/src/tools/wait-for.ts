import { z } from "zod";
import type { WaitForInputSchema } from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { assertManagedTab } from "./tabs.js";
import { inspectNode } from "./element-inspection-page.js";
import { evaluationValue, InspectionSchema, inspectElementValue,
  withPageScope } from "./element-inspection.js";

import { observationCollector } from "../observation/collector.js";
import { getFrameAxTree } from "./ax-tree.js";
import { matchingNodes } from "./ax-matching.js";
import { inspectSemanticNode } from "./semantic-inspection.js";
import { axValue, stringValue } from "./ax-tree.js";
import { withFrameNode } from "./frame-scope.js";
import { compactActual } from "./wait-actual.js";

type WaitInput = z.infer<typeof WaitForInputSchema>;
type Inspection = z.infer<typeof InspectionSchema>;
type Actual = Inspection | { attached: false } | { url: string }
  | { pending: true } | { inflight: number; idleForMs: number };

async function sample(input: WaitInput): Promise<Actual> {
  await assertManagedTab(input.tabId);
  if (input.state === "url") {
    const tab = await chrome.tabs.get(input.tabId);
    return { url: tab.url ?? "" };
  }
  if (input.backendNodeId !== undefined) {
    try {
      return await inspectElementValue({ ...input,
        backendNodeId: input.backendNodeId }, input);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/No node with given id|Could not find node with given id/.test(message)
        || message === "Element is detached from its document.") {
        return { attached: false };
      }
      throw error;
    }
  }
  return await withPageScope(input.tabId, input.frameId, async (scope) => {
    if (input.query !== undefined || input.role !== undefined || input.name !== undefined) {
      const node = matchingNodes(input, await getFrameAxTree(scope)).find((item) =>
        !/^(RootWebArea|WebArea)$/i.test(stringValue(axValue(item.role))));
      if (!node) return { attached: false };
      return await withFrameNode(scope, node.backendDOMNodeId!, async (objectId) =>
        InspectionSchema.parse(evaluationValue(await debuggerManager.command(
          scope.target, "Runtime.callFunctionOn", {
            objectId, functionDeclaration: "function(comparison) { return ("
              + inspectSemanticNode.toString() + ").call(this, comparison, "
              + inspectNode.toString() + "); }",
            arguments: [{ value: input }], returnByValue: true,
          },
        ))));
    }
    const raw = await debuggerManager.command(scope.target, "Runtime.evaluate", {
      contextId: scope.contextId, returnByValue: true,
      expression: "(() => { const node = document.querySelector(" +
        `${JSON.stringify(input.selector)}); return node ? ` +
        `(${inspectNode.toString()}).call(node, ${JSON.stringify(input)}) ` +
        ": {attached:false}; })()",
    });
    return z.union([InspectionSchema, z.object({ attached: z.literal(false) })])
      .parse(evaluationValue(raw));
  });
}

export function matchesWait(input: WaitInput, actual: Actual): boolean {
  const matches = (value: string) => input.match === "contains"
    ? value.includes(input.expected!) : value === input.expected;
  if ("pending" in actual) return false;
  if ("inflight" in actual) return actual.inflight === 0
    && actual.idleForMs >= (input.idleMs ?? 500);
  if ("url" in actual) return input.state === "url" && matches(actual.url);
  if (input.state === "detached") return !actual.attached;
  if (input.state === "hidden") return !actual.attached || !actual.visible;
  if (!actual.attached) return false;
  switch (input.state) {
    case "attached": return true;
    case "visible": return actual.visible;
    case "enabled": return actual.enabled;
    case "disabled": return !actual.enabled;
    case "text": case "value":
      if (actual.sensitive) {
        throw new ToolError("TOOL_ERROR", "Cannot compare sensitive element content.");
      }
      return actual.contentMatched;
    default: return false;
  }
}

export async function waitFor(input: WaitInput, budgetMs = 30_000) {
  const started = Date.now();
  const duration = Math.min(input.timeoutMs, Math.max(0, budgetMs - 250));
  const deadline = started + duration;
  let actual: Actual = { pending: true };
  let stopped = false;
  let network: Awaited<ReturnType<typeof observationCollector.networkActivity>>
    | undefined;
  let networkStarted = 0;
  const result = (matched: boolean) => ({ content: JSON.stringify({
    matched, timedOut: !matched, elapsedMs: Date.now() - started,
    actual: !matched && network ? {
      ...networkSnapshot(network, networkStarted), ...network.pendingRequests(),
    } : compactActual(input, actual, matched),
  }) });
  const poll = async () => {
    do {
      if (input.state === "network_idle") {
        if (!network) {
          await assertManagedTab(input.tabId);
          network = await observationCollector.networkActivity(input.tabId, input);
          if (stopped) { network.dispose(); return result(false); }
          networkStarted = Date.now();
        }
        actual = networkSnapshot(network, networkStarted);
      } else actual = await sample(input);
      if (stopped) return result(false);
      if (matchesWait(input, actual)) return result(true);
      const remaining = deadline - Date.now();
      if (remaining <= 0) return result(false);
      // Long waits poll less often to keep CDP traffic low.
      const interval = Date.now() - started > 20_000 ? 500 : 100;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(interval, remaining)));
    } while (!stopped);
    return result(false);
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([poll(), new Promise<ReturnType<typeof result>>(
      (resolve, reject) => { timer = setTimeout(() => {
        try { resolve(result(false)); } catch (error) { reject(error); }
      }, duration === 0 ? Math.max(1, budgetMs - 250) : duration); },
    )]);
  } finally {
    stopped = true;
    network?.dispose();
    clearTimeout(timer);
  }
}

function networkSnapshot(
  network: Awaited<ReturnType<typeof observationCollector.networkActivity>>,
  started: number,
) {
  const snapshot = network.snapshot();
  return { ...snapshot,
    idleForMs: Math.min(snapshot.idleForMs, Date.now() - started) };
}
