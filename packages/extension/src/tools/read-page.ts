import { z } from "zod";

import { ReadPageInputSchema } from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { toToolError } from "../errors.js";
import {
  AxPropertySchema,
  axValue,
  getAxTree,
  getFrameAxTree,
  stringValue,
  type AxNode,
} from "./ax-tree.js";
import { withFrameRead } from "./frame-references.js";

type ReadPageInput = z.infer<typeof ReadPageInputSchema>;

const ViewportSchema = z.object({
  result: z.object({
    value: z.object({
      width: z.number().positive(),
      height: z.number().positive(),
    }),
  }),
});

const INTERACTIVE_ROLES = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "menuitem",
  "radio",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
]);
const IMPORTANT_PROPERTIES = new Set([
  "checked",
  "disabled",
  "expanded",
  "focused",
  "level",
  "selected",
  "value",
]);

function formatProperty(raw: unknown): string[] {
  const propertyResult = AxPropertySchema.safeParse(raw);
  if (!propertyResult.success) {
    return [];
  }
  const property = propertyResult.data;
  if (!IMPORTANT_PROPERTIES.has(property.name)) {
    return [];
  }
  const value = axValue(property.value);
  return value === undefined
    ? []
    : [`${property.name}=${JSON.stringify(value)}`];
}

interface RenderContext {
  depth: number;
  ancestorName: string;
}
interface RenderedNode {
  text: string;
  referenceId: number;
  referenceEnd: number;
}

function formatNode(
  node: AxNode, context: RenderContext, referenceFor: (id: number) => number,
): RenderedNode | undefined {
  if (node.ignored || node.backendDOMNodeId === undefined) {
    return undefined;
  }
  const role = stringValue(axValue(node.role)) || "generic";
  const name = stringValue(axValue(node.name));
  if (!name && !INTERACTIVE_ROLES.has(role)) {
    return undefined;
  }
  if (role === "StaticText" && context.ancestorName.includes(name)) {
    return undefined;
  }
  const properties = (node.properties ?? []).flatMap(formatProperty);
  const suffix = properties.length > 0 ? ` ${properties.join(" ")}` : "";
  const indent = "  ".repeat(context.depth);
  const referenceId = referenceFor(node.backendDOMNodeId);
  const base = `${indent}${role} ${JSON.stringify(name)} [ref_${referenceId}]`;
  return { text: `${base}${suffix}`, referenceId,
    referenceEnd: base.length };
}

// Walk the tree in document order via childIds; nodes without ids (or whose
// parent is unknown) are treated as roots so partial trees still render.
function renderTree(
  nodes: AxNode[], referenceFor: (id: number) => number = (id) => id,
): RenderedNode[] {
  const byId = new Map(nodes.flatMap((n) => (n.nodeId ? [[n.nodeId, n] as const] : [])));
  const roots = nodes.filter((n) => !n.parentId || !byId.has(n.parentId));
  const lines: RenderedNode[] = [];
  const visited = new Set<AxNode>();
  const visit = (node: AxNode, context: RenderContext): void => {
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    const line = formatNode(node, context, referenceFor);
    if (line !== undefined) {
      lines.push(line);
    }
    const name = stringValue(axValue(node.name));
    const childContext: RenderContext = {
      depth: line === undefined ? context.depth : context.depth + 1,
      ancestorName: line === undefined ? context.ancestorName : name,
    };
    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId);
      if (child) {
        visit(child, childContext);
      }
    }
  };
  for (const root of roots) {
    visit(root, { depth: 0, ancestorName: "" });
  }
  return lines;
}

function truncateOutput(body: string, footer: string, maxChars: number): string {
  const complete = `${body}\n${footer}`;
  if (complete.length <= maxChars) {
    return complete;
  }
  const notice = "\n[Truncated: output exceeded maxChars.]\n";
  const available = Math.max(0, maxChars - notice.length - footer.length);
  return `${body.slice(0, available)}${notice}${footer}`;
}

export async function readPage(input: ReadPageInput): Promise<Record<string, unknown>> {
  try {
    if (input.frameId !== undefined) return await readFramePage(input);
    const nodes = await getAxTree(input.tabId);
    const viewport = ViewportSchema.parse(
      await debuggerManager.send<unknown>(input.tabId, "Runtime.evaluate", {
        expression: "({ width: innerWidth, height: innerHeight })",
        returnByValue: true,
      }),
    ).result.value;
    const body = renderTree(nodes).map((line) => line.text).join("\n");
    const footer = `Viewport: ${viewport.width}x${viewport.height}`;
    return { content: truncateOutput(body, footer, input.maxChars) };
  } catch (error) {
    throw toToolError(error);
  }
}

async function readFramePage(input: ReadPageInput): Promise<Record<string, unknown>> {
  return await withFrameRead(input.tabId, input.frameId!, async (scope, issue) => {
    const nodes = await getFrameAxTree(scope);
    const viewport = ViewportSchema.parse(await debuggerManager.command(
      scope.target, "Runtime.evaluate", {
        contextId: scope.contextId,
        expression: "({ width: innerWidth, height: innerHeight })",
        returnByValue: true,
      },
    )).result.value;
    const lines = renderTree(nodes, issue);
    const header = `Frame: ${JSON.stringify(scope.frameId)}`;
    const body = [header, ...lines.map((line) => line.text)].join("\n");
    const footer = `Viewport: ${viewport.width}x${viewport.height}`;
    const content = truncateOutput(body, footer, input.maxChars);
    const bodyLimit = body.length + footer.length + 1 <= input.maxChars
      ? body.length : Math.max(0, input.maxChars - footer.length
        - "\n[Truncated: output exceeded maxChars.]\n".length);
    let offset = header.length + 1;
    const references = lines.flatMap((line) => {
      const visible = offset + line.referenceEnd <= bodyLimit;
      offset += line.text.length + 1;
      return visible ? [line.referenceId] : [];
    });
    return { content, references };
  });
}
