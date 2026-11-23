import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import {
  validateFrameScope, withFrameNode, withFrameScope, type FrameScope,
} from "./frame-scope.js";

const MAX_FRAMES = 128;
const MAX_TAB_FRAMES = 32;
const MAX_FRAME_REFS = 16_000;
const MAX_TOTAL_REFS = 32_000;
interface References {
  tabId: number;
  document: string;
  nodes: Map<number, number>;
}
const references = new Map<string, References>();
const random = crypto.getRandomValues(new Uint32Array(2));
let sequence = 2 ** 40 + (random[0]! & 0x7ffff) * 2 ** 32 + random[1]!;

function clearTab(tabId: number): void {
  for (const [key, entry] of references) {
    if (entry.tabId === tabId) references.delete(key);
  }
}
debuggerManager.onDetached(clearTab);
chrome.tabs.onRemoved.addListener(clearTab);

function keyFor(scope: FrameScope): string {
  return JSON.stringify([scope.tabId, scope.frameId]);
}

function documentFor(scope: FrameScope): string {
  return JSON.stringify(scope.documents);
}

function remember(scope: FrameScope, issued: Map<number, number>): void {
  const key = keyFor(scope);
  const document = documentFor(scope);
  const previous = references.get(key);
  const nodes = new Map(previous?.document === document ? previous.nodes : []);
  for (const [id, nativeId] of issued) {
    nodes.delete(id);
    nodes.set(id, nativeId);
  }
  while (nodes.size > MAX_FRAME_REFS) nodes.delete(nodes.keys().next().value!);
  references.delete(key);
  references.set(key, { tabId: scope.tabId, document, nodes });
  prune(scope.tabId);
}

function prune(tabId: number): void {
  const tabKeys = [...references].filter(([, entry]) => entry.tabId === tabId)
    .map(([key]) => key);
  while (tabKeys.length > MAX_TAB_FRAMES) references.delete(tabKeys.shift()!);
  let total = [...references.values()].reduce((count, entry) =>
    count + entry.nodes.size, 0);
  while (references.size > MAX_FRAMES || total > MAX_TOTAL_REFS) {
    const [key, entry] = references.entries().next().value!;
    references.delete(key);
    total -= entry.nodes.size;
  }
}

export async function withFrameRead(
  tabId: number, frameId: string,
  work: (scope: FrameScope, issue: (nativeId: number) => number) =>
    Promise<{ content: string; references: number[] }>,
): Promise<{ content: string }> {
  const pending = new Map<number, number>();
  const issue = (nativeId: number): number => {
    if (sequence >= Number.MAX_SAFE_INTEGER) {
      throw new ToolError("TOOL_ERROR", "Frame reference identifiers are exhausted.");
    }
    const id = ++sequence;
    pending.set(id, nativeId);
    return id;
  };
  const result = await withFrameScope(tabId, frameId, async (scope) => {
    const value = await work(scope, issue);
    await validateFrameScope(scope);
    return { scope, ...value };
  });
  const visible = new Map(result.references.map((id) => [id, pending.get(id)!]));
  remember(result.scope, visible);
  return { content: result.content };
}

export async function withFrameReference<T>(
  scope: FrameScope, referenceId: number,
  work: (objectId: string, backendNodeId: number) => Promise<T>,
): Promise<T> {
  const key = keyFor(scope);
  const entry = references.get(key);
  if (entry?.document !== documentFor(scope) || !entry.nodes.has(referenceId)) {
    if (entry?.document !== documentFor(scope)) references.delete(key);
    throw new ToolError("TOOL_ERROR",
      "Frame reference is stale or unknown. Read or find the frame again.");
  }
  const backendNodeId = entry.nodes.get(referenceId)!;
  return await withFrameNode(scope, backendNodeId,
    (objectId) => work(objectId, backendNodeId));
}
