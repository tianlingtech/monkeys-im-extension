import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import type { FrameScope } from "./frame-scope.js";

const AxValueSchema = z
  .object({ value: z.unknown().optional() })
  .passthrough();
export const AxPropertySchema = z
  .object({
    name: z.string(),
    value: z.unknown(),
  })
  .passthrough();
const AxNodeSchema = z
  .object({
    nodeId: z.string().optional(),
    parentId: z.string().optional(),
    childIds: z.array(z.string()).optional(),
    ignored: z.boolean().optional(),
    role: z.unknown().optional(),
    name: z.unknown().optional(),
    value: z.unknown().optional(),
    backendDOMNodeId: z.number().int().positive().optional(),
    properties: z.array(z.unknown()).optional(),
  })
  .passthrough();
export type AxNode = z.infer<typeof AxNodeSchema>;
const AxTreeSchema = z.object({ nodes: z.array(z.unknown()) });

export function stringValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}

export function axValue(raw: unknown): unknown {
  const result = AxValueSchema.safeParse(raw);
  return result.success ? result.data.value : undefined;
}

function parseNodes(rawNodes: unknown[]): AxNode[] {
  return rawNodes.flatMap((raw) => {
    const result = AxNodeSchema.safeParse(raw);
    return result.success ? [result.data] : [];
  });
}

export async function getAxTree(tabId: number): Promise<AxNode[]> {
  await debuggerManager.send(tabId, "Accessibility.enable");
  const tree = AxTreeSchema.parse(
    await debuggerManager.send<unknown>(tabId, "Accessibility.getFullAXTree"),
  );
  return parseNodes(tree.nodes);
}

export async function getFrameAxTree(scope: FrameScope): Promise<AxNode[]> {
  await debuggerManager.command(scope.target, "Accessibility.enable");
  const tree = AxTreeSchema.parse(await debuggerManager.command(
    scope.target, "Accessibility.getFullAXTree", { frameId: scope.frameId },
  ));
  return parseNodes(tree.nodes);
}

export function documentOrder(nodes: AxNode[]): AxNode[] {
  const byId = new Map(nodes.flatMap((n) => n.nodeId ? [[n.nodeId, n]] : []));
  const visited = new Set<AxNode>();
  const ordered: AxNode[] = [];
  const visit = (node: AxNode): void => {
    if (visited.has(node)) return;
    visited.add(node);
    ordered.push(node);
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) visit(child);
    }
  };
  nodes.filter((n) => !n.parentId || !byId.has(n.parentId)).forEach(visit);
  nodes.forEach(visit);
  return ordered;
}
