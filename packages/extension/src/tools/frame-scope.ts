import { z } from "zod";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import {
  discoverFrames, DocumentSchema, DOM_NODE_LIMIT, FRAME_LIMIT, FrameTreeSchema,
  type FrameDescription,
} from "./frame-discovery.js";
import { withFrameTarget } from "./frame-target.js";
import {
  frameCleanupError, isMissingFrameResource, targetIsGone,
} from "./frame-cleanup.js";

const OwnerSchema = z.object({ backendNodeId: z.number().int().positive() });
const WorldSchema = z.object({ executionContextId: z.number().int().positive() });
const ObjectSchema = z.object({ object: z.object({ objectId: z.string().min(1) }) });
const ValidNodeSchema = z.object({ result: z.object({ value: z.boolean() }) });
const FrameDocumentSchema = z.object({ frame: z.object({
  id: z.string().min(1), loaderId: z.string(),
}), childFrames: z.array(z.unknown()).optional() });

interface FrameDocument {
  target: chrome.debugger.Debuggee;
  frameId: string;
  loaderId: string;
}

export interface FrameOwner {
  parentTarget: chrome.debugger.Debuggee;
  childTarget: chrome.debugger.Debuggee;
  frameId: string;
  backendNodeId: number;
}

export interface FrameScope {
  tabId: number;
  target: chrome.debugger.Debuggee;
  frameId: string;
  contextId: number;
  owners: FrameOwner[];
  documents: FrameDocument[];
}

class FrameSearch {
  private visitedNodes = 0;
  private readonly seen = new Set<string>();

  public constructor(private readonly tabId: number) {}

  public async run<T>(
    target: chrome.debugger.Debuggee, wanted: string,
    owners: FrameOwner[], work: (scope: FrameScope) => Promise<T>,
    documents: FrameDocument[] = [],
  ): Promise<{ value: T } | undefined> {
    const rawTree = await debuggerManager.command(target, "Page.getFrameTree");
    const { frameTree: { frame } } = FrameTreeSchema.parse(
      rawTree,
    );
    if (owners.length && owners.at(-1)!.frameId !== frame.id) {
      throw new ToolError("TOOL_ERROR", "Frame target changed during selection.");
    }
    const main: FrameDescription = { frameId: frame.id,
      parentFrameId: null, url: frame.url, remote: false };
    const current = frameDocuments(rawTree);
    const chain = [...documents, frameDocument(target, frame.id, current)];
    const { root } = DocumentSchema.parse(await debuggerManager.command(
      target, "DOM.getDocument", { depth: -1, pierce: true },
    ));
    const found = discoverFrames(root, main, DOM_NODE_LIMIT - this.visitedNodes);
    this.visitedNodes += found.visited;
    const local = found.frames.find((item) => item.frameId === wanted && !item.remote);
    if (local) {
      const selected = [...chain, frameDocument(target, wanted, current)];
      return { value: await this.work(target, wanted, owners, selected, work) };
    }
    const remotes = found.frames.filter((item) => item.remote)
      .sort((left, right) => Number(right.frameId === wanted)
        - Number(left.frameId === wanted));
    for (const remote of remotes) {
      if (this.seen.has(remote.frameId)) continue;
      if (this.seen.size >= FRAME_LIMIT || this.visitedNodes >= DOM_NODE_LIMIT) {
        throw new ToolError("TOOL_ERROR", "Frame selection exceeded discovery limits.");
      }
      this.seen.add(remote.frameId);
      const result = await this.enter(target, remote.frameId, wanted,
        owners, chain, work);
      if (result !== undefined) return result;
    }
    if (found.truncated) {
      throw new ToolError("TOOL_ERROR", "Frame selection exceeded discovery limits.");
    }
    return undefined;
  }

  private async enter<T>(
    parentTarget: chrome.debugger.Debuggee, frameId: string, wanted: string,
    owners: FrameOwner[], documents: FrameDocument[],
    work: (scope: FrameScope) => Promise<T>,
  ): Promise<{ value: T } | undefined> {
    const owner = OwnerSchema.parse(await debuggerManager.command(
      parentTarget, "DOM.getFrameOwner", { frameId },
    ));
    return await withFrameTarget(frameId, async (childTarget) => {
      const chain = [...owners, { parentTarget, childTarget, frameId,
        backendNodeId: owner.backendNodeId }];
      return await this.run(childTarget, wanted, chain, work, documents);
    });
  }

  private async work<T>(
    target: chrome.debugger.Debuggee, frameId: string, owners: FrameOwner[],
    documents: FrameDocument[],
    work: (scope: FrameScope) => Promise<T>,
  ): Promise<T> {
    const { executionContextId: contextId } = WorldSchema.parse(
      await debuggerManager.command(target, "Page.createIsolatedWorld", {
        frameId, worldName: "mie-frame-actions",
      }),
    );
    const scope = { tabId: this.tabId, target, frameId, contextId, owners, documents };
    await validateFrameScope(scope);
    return await work(scope);
  }
}

export async function withFrameScope<T>(
  tabId: number, frameId: string, work: (scope: FrameScope) => Promise<T>,
): Promise<T> {
  await debuggerManager.ensureAttached(tabId);
  const result = await new FrameSearch(tabId).run({ tabId }, frameId, [], work);
  if (result === undefined) {
    throw new ToolError("TOOL_ERROR", "Frame does not belong to the target tab.");
  }
  return result.value;
}

export async function validateFrameScope(scope: FrameScope): Promise<void> {
  await chrome.tabs.get(scope.tabId);
  if (!await debuggerManager.isAttached(scope.tabId)) {
    throw new ToolError("TOOL_ERROR", "Debugger detached during frame operation.");
  }
  const snapshots = new Map<string, Map<string, string>>();
  for (const document of scope.documents) {
    const key = JSON.stringify(document.target);
    if (!snapshots.has(key)) {
      snapshots.set(key, frameDocuments(await debuggerManager.command(
        document.target, "Page.getFrameTree",
      )));
    }
    if (snapshots.get(key)!.get(document.frameId) !== document.loaderId) {
      throw new ToolError("TOOL_ERROR", "Frame document changed during operation.");
    }
  }
  for (const owner of scope.owners) {
    const current = OwnerSchema.parse(await debuggerManager.command(
      owner.parentTarget, "DOM.getFrameOwner", { frameId: owner.frameId },
    ));
    if (current.backendNodeId !== owner.backendNodeId) {
      throw new ToolError("TOOL_ERROR", "Frame ownership changed during operation.");
    }
  }
}

export async function resolveFrameNode(
  scope: FrameScope, backendNodeId: number,
): Promise<string> {
  const { object: { objectId } } = ObjectSchema.parse(await debuggerManager.command(
    scope.target, "DOM.resolveNode", { backendNodeId,
      executionContextId: scope.contextId },
  ));
  try {
    await assertFrameNode(scope, objectId);
    return objectId;
  } catch (error) {
    await releaseFrameNode(scope, objectId, error);
    throw error;
  }
}

function frameNodeIsValid(this: Node | { element?: Node }, connected: boolean) {
  const node = this instanceof Node ? this : this.element;
  return node instanceof Node && node.ownerDocument === document
    && (!connected || node.isConnected === true);
}

export async function assertFrameNode(scope: FrameScope, objectId: string) {
  await validateFrameScope(scope);
  const valid = async (connected: boolean) => ValidNodeSchema.parse(
    await debuggerManager.command(scope.target, "Runtime.callFunctionOn", {
      objectId, functionDeclaration: frameNodeIsValid.toString(),
      arguments: [{ value: connected }], returnByValue: true,
    }),
  ).result.value;
  if (!await valid(true)) {
    if (await valid(false)) {
      throw new ToolError("TOOL_ERROR", "Element is detached from its document.");
    }
    throw new ToolError("TOOL_ERROR", "Node is stale or belongs to another frame.");
  }
}

export async function releaseFrameNode(
  scope: FrameScope, objectId: string, operationError?: unknown,
): Promise<void> {
  try {
    await debuggerManager.command(scope.target, "Runtime.releaseObject", { objectId });
  } catch (error) {
    const errors = operationError === undefined ? [error] : [operationError, error];
    let gone = false;
    try {
      gone = isMissingFrameResource(error) && await frameObjectIsGone(scope);
    } catch (verificationError) {
      throw frameCleanupError("Frame node cleanup verification failed",
        [...errors, verificationError]);
    }
    if (!gone) throw frameCleanupError("Frame node cleanup failed", errors);
  }
}

async function frameObjectIsGone(scope: FrameScope): Promise<boolean> {
  try {
    const current = frameDocuments(await debuggerManager.command(
      scope.target, "Page.getFrameTree",
    ));
    const original = scope.documents.at(-1)!;
    if (current.get(scope.frameId) !== original.loaderId) return true;
    await debuggerManager.command(scope.target, "Runtime.evaluate", {
      contextId: scope.contextId, expression: "0", returnByValue: true,
    });
    return false;
  } catch (error) {
    if (!isMissingFrameResource(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/Cannot find context/i.test(message)) return true;
    return await targetIsGone(scope.target);
  }
}

function frameDocuments(raw: unknown): Map<string, string> {
  const { frameTree } = z.object({ frameTree: z.unknown() }).parse(raw);
  const stack = [frameTree];
  const result = new Map<string, string>();
  let visited = 0;
  while (stack.length) {
    if (visited++ >= DOM_NODE_LIMIT) {
      throw new ToolError("TOOL_ERROR", "Frame selection exceeded discovery limits.");
    }
    const current = FrameDocumentSchema.parse(stack.pop());
    if (result.has(current.frame.id)) {
      throw new ToolError("TOOL_ERROR",
        "Frame tree contains duplicate frame identities.");
    }
    result.set(current.frame.id, current.frame.loaderId);
    stack.push(...(current.childFrames ?? []));
  }
  return result;
}

function frameDocument(
  target: chrome.debugger.Debuggee, frameId: string, frames: Map<string, string>,
): FrameDocument {
  const loaderId = frames.get(frameId);
  if (loaderId === undefined) {
    throw new ToolError("TOOL_ERROR",
      "Frame document is unavailable. Read the frame again.");
  }
  return { target, frameId, loaderId };
}

export async function withFrameNode<T>(
  scope: FrameScope, backendNodeId: number,
  work: (objectId: string) => Promise<T>,
): Promise<T> {
  const objectId = await resolveFrameNode(scope, backendNodeId);
  let operationError: unknown;
  try {
    return await work(objectId);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    await releaseFrameNode(scope, objectId, operationError);
  }
}
