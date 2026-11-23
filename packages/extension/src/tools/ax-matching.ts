import { axValue, documentOrder, stringValue, type AxNode } from "./ax-tree.js";
import { ToolError } from "../errors.js";

export interface SemanticFilter {
  query?: string; role?: string; name?: string; exact?: boolean;
}

export function matchesFields(
  input: SemanticFilter, role: string, name: string, value: string,
): boolean {
  if (input.role !== undefined &&
    role.toLowerCase() !== input.role.trim().toLowerCase()) return false;
  if (input.name !== undefined) {
    const actual = name.replace(/\s+/g, " ").trim();
    const expected = input.name.replace(/\s+/g, " ").trim();
    const matched = input.exact ? actual === expected
      : actual.toLowerCase().includes(expected.toLowerCase());
    if (!matched) return false;
  }
  const query = input.query?.toLowerCase();
  return query === undefined || [role, name, value].some((field) =>
    field.toLowerCase().includes(query));
}

function graph(tree: AxNode[]) {
  const edges = new Map<string, Set<string>>();
  const connect = (a: string, b: string) => {
    if (!edges.has(a)) edges.set(a, new Set());
    edges.get(a)!.add(b);
  };
  for (const node of tree) {
    if (!node.nodeId) continue;
    for (const child of node.childIds ?? []) {
      connect(node.nodeId, child); connect(child, node.nodeId);
    }
    if (node.parentId) {
      connect(node.nodeId, node.parentId); connect(node.parentId, node.nodeId);
    }
  }
  return edges;
}

function descendantIds(tree: AxNode[], within: number): Set<string> {
  const parent = tree.find((node) => node.backendDOMNodeId === within);
  if (!parent?.nodeId) {
    throw new ToolError("TOOL_ERROR", "Parent ref is absent from the accessibility tree.");
  }
  const children = new Map<string, Set<string>>();
  for (const node of tree) {
    if (!node.nodeId) continue;
    if (!children.has(node.nodeId)) children.set(node.nodeId, new Set());
    for (const id of node.childIds ?? []) children.get(node.nodeId)!.add(id);
    if (!node.parentId) continue;
    if (!children.has(node.parentId)) children.set(node.parentId, new Set());
    children.get(node.parentId)!.add(node.nodeId);
  }
  const result = new Set<string>();
  const queue = [...(children.get(parent.nodeId) ?? [])];
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index]!;
    if (id === parent.nodeId || result.has(id)) continue;
    result.add(id);
    queue.push(...(children.get(id) ?? []));
  }
  return result;
}

function distances(tree: AxNode[], near: string): Map<string, number> {
  const edges = graph(tree);
  const anchors = tree.filter((node) => !node.ignored && [node.name, node.value]
    .some((field) => stringValue(axValue(field)).toLowerCase().includes(near.toLowerCase())));
  const queue = anchors.flatMap((node) => node.nodeId ? [node.nodeId] : []);
  const distance = new Map(queue.map((id) => [id, 0]));
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index]!;
    for (const next of edges.get(id) ?? []) {
      if (distance.has(next)) continue;
      distance.set(next, distance.get(id)! + 1);
      queue.push(next);
    }
  }
  return distance;
}

export function matchingNodes(
  input: SemanticFilter & { within?: number; near?: string },
  tree: AxNode[], selected?: Set<number>,
): AxNode[] {
  const allowed = input.within === undefined ? undefined : descendantIds(tree, input.within);
  const matched = documentOrder(tree).filter((node) => {
    if (node.ignored || node.backendDOMNodeId === undefined) return false;
    if (selected && !selected.has(node.backendDOMNodeId)) return false;
    if (allowed && (!node.nodeId || !allowed.has(node.nodeId))) return false;
    return matchesFields(input, stringValue(axValue(node.role)),
      stringValue(axValue(node.name)), stringValue(axValue(node.value)));
  });
  if (input.near === undefined) return matched;
  const distance = distances(tree, input.near);
  return matched.filter((node) => node.nodeId && distance.has(node.nodeId))
    .sort((a, b) => distance.get(a.nodeId!)! - distance.get(b.nodeId!)!);
}
