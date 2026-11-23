import type { z } from "zod";
import { FIND_MAX_MATCHES, type FindInputSchema } from "@mie/tool-defs/schemas";

import { toToolError } from "../errors.js";
import { AxPropertySchema, axValue, getAxTree, getFrameAxTree,
  stringValue, type AxNode } from "./ax-tree.js";
import { withElement } from "./element-inspection.js";
import { withFrameReference } from "./frame-references.js";
import { matchingNodes } from "./ax-matching.js";
import { nodeBox } from "./node-box.js";
import { selectorBackendIds } from "./selector-nodes.js";
import { withFrameRead } from "./frame-references.js";

type FindInput = z.infer<typeof FindInputSchema>;

export async function find(input: FindInput, budgetMs = 30_000) {
  try {
    if (!input.timeoutMs) return { content: (await sample(input)).content };
    return await waitForMatches(input, budgetMs);
  } catch (error) {
    throw toToolError(error);
  }
}

async function sample(input: FindInput) {
  if (input.frameId !== undefined) {
    let references: number[] = [];
    const output = await withFrameRead(input.tabId, input.frameId, async (scope, issue) => {
      const within = input.within === undefined ? undefined
        : await withFrameReference(scope, input.within, async (_object, id) => id);
      const result = findNodes({ ...input, within }, await getFrameAxTree(scope), issue);
      references = result.references;
      return { ...result,
        content: `Frame: ${JSON.stringify(scope.frameId)}\n${result.content}` };
    });
    return { ...output, references };
  }
  if (input.within !== undefined) {
    await withElement({ tabId: input.tabId, backendNodeId: input.within },
      async () => undefined);
  }
  const selected = input.selector === undefined ? undefined
    : await selectorBackendIds(input.tabId, input.selector);
  const result = findNodes(input, await getAxTree(input.tabId), undefined, selected);
  if (!input.includeBox || !result.references.length) return result;
  const boxes = await Promise.all(result.references.map(
    async (id) => await nodeBox(input.tabId, id)));
  const lines = result.content.split("\n").map((line, index) =>
    boxes[index] ? `${line} box=${JSON.stringify(boxes[index])}` : line);
  return { ...result, content: lines.join("\n") };
}

async function waitForMatches(input: FindInput, budgetMs: number) {
  const started = Date.now();
  const duration = Math.min(input.timeoutMs!, Math.max(0, budgetMs - 250));
  let stopped = false;
  let content = "No elements matched before the wait deadline.";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = (matched: boolean) => ({ content, matched, timedOut: !matched,
    elapsedMs: Date.now() - started });
  const poll = async () => {
    do {
      const current = await sample(input);
      if (stopped) return result(false);
      content = current.content;
      if (current.references.length) return result(true);
      const remaining = started + duration - Date.now();
      if (remaining <= 0) return result(false);
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, remaining)));
    } while (!stopped);
    return result(false);
  };
  try {
    return await Promise.race([poll(), new Promise<ReturnType<typeof result>>(
      (resolve) => { timer = setTimeout(() => resolve(result(false)), duration); },
    )]);
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
}

function findNodes(
  input: FindInput, tree: AxNode[], referenceFor: (id: number) => number = (id) => id,
  selected?: Set<number>,
): {
  content: string; references: number[];
} {
  const matches = matchingNodes(input, tree, selected).map((node) => {
    const role = stringValue(axValue(node.role));
    const name = stringValue(axValue(node.name));
    const value = stringValue(axValue(node.value));
    const disabled = (node.properties ?? []).some((raw) => {
      const parsed = AxPropertySchema.safeParse(raw);
      return parsed.success && parsed.data.name === "disabled"
        && axValue(parsed.data.value) === true;
    });
    const suffix = (value ? ` value=${JSON.stringify(value)}` : "")
      + (disabled ? " disabled=true" : "");
    return { node, role, name, suffix };
  });
  if (matches.length === 0) {
    return { content: input.selector !== undefined
      ? selectorMiss(input.selector, tree, selected)
      : input.role !== undefined || input.name !== undefined
      ? "No elements matched the semantic filters."
      : `No elements matched ${JSON.stringify(input.query)}.`, references: [] };
  }
  const rendered = input.nth === undefined ? matches.slice(0, FIND_MAX_MATCHES)
    : matches.slice(input.nth, input.nth + 1);
  if (!rendered.length) return {
    content: "No elements matched the requested nth index.", references: [],
  };
  const references = rendered.map((match) => referenceFor(match.node.backendDOMNodeId!));
  const lines = rendered.map((match, index) => `[ref_${references[index]}] ` +
    `${match.role} ${JSON.stringify(match.name)}${match.suffix}`);
  if (input.nth === undefined && matches.length > FIND_MAX_MATCHES) {
    lines.push(`More than ${FIND_MAX_MATCHES} matches; narrow the query.`);
  }
  return { content: lines.join("\n"), references };
}

function selectorMiss(
  selector: string, tree: AxNode[], selected?: Set<number>,
): string {
  const quoted = JSON.stringify(selector);
  const accessible = tree.some((node) => !node.ignored
    && node.backendDOMNodeId !== undefined && selected?.has(node.backendDOMNodeId));
  if (!selected?.size || accessible) {
    return `No accessible elements matched selector ${quoted}.`;
  }
  return `Selector ${quoted} matched ${selected.size} DOM element(s), but none are in `
    + "the accessibility tree (aria-hidden or inert; a dialog or menu may be open).";
}
