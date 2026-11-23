import { z } from "zod";

import {
  PreparedFileInputInputSchema,
} from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { ToolError, toToolError } from "../errors.js";
import { FrameTreeSchema } from "./frame-discovery.js";
import { readFileState, matchesFiles } from "./file-input-state.js";
import { selectWithEvidence, selectionUnconfirmed } from "./file-input-selection.js";
import { assertFrameNode, withFrameScope } from "./frame-scope.js";
import { withFrameReference } from "./frame-references.js";

const ObjectSchema = z.object({ object: z.object({ objectId: z.string().min(1) }) });
const WorldSchema = z.object({ executionContextId: z.number().int().positive() });
const FILE_ERROR_LIMIT = 400;
const FILE_WORLD_NAME = "mie-file-input";
type Input = z.infer<typeof PreparedFileInputInputSchema>;

async function resolveInput(tabId: number, backendNodeId: number): Promise<string> {
  const { frameTree: { frame } } = FrameTreeSchema.parse(
    await debuggerManager.send(tabId, "Page.getFrameTree"),
  );
  const world = WorldSchema.parse(await debuggerManager.command(
    { tabId }, "Page.createIsolatedWorld",
    { frameId: frame.id, worldName: FILE_WORLD_NAME },
  ));
  const { object } = ObjectSchema.parse(await debuggerManager.command(
    { tabId }, "DOM.resolveNode", { backendNodeId,
      executionContextId: world.executionContextId },
  ));
  return object.objectId;
}

async function selectFiles(
  input: Input, objectId: string, target: chrome.debugger.Debuggee,
  onDispatch: () => void, validate?: () => Promise<void>,
) {
  const before = await readFileState(target, objectId, false, validate !== undefined);
  if (!before.connected || before.disabled || before.directory) {
    throw new ToolError("TOOL_ERROR",
      "File input is disconnected, disabled or directory-only.");
  }
  if (!before.multiple && input.files.length > 1) {
    throw new ToolError("TOOL_ERROR",
      "Single file input cannot accept multiple files.");
  }
  await validate?.();
  if (input.files.length > 0) {
    return await selectWithEvidence(input, objectId, target, onDispatch);
  }
  onDispatch();
  const after = await readFileState(target, objectId, true, validate !== undefined);
  if (!after.connected || !matchesFiles(after, input.verifiedFiles)) {
    throw new ToolError("TOOL_ERROR", "File clearing result is unconfirmed. " +
      "The page may already have processed the change. Inspect it before retrying.");
  }
  return { content: JSON.stringify({ backendNodeId: input.backendNodeId,
    ...(input.frameId === undefined ? {} : { frameId: input.frameId }),
    files: after.files, cleared: true, verification: "current-state",
    inputState: "cleared" }) };
}

export async function setInputFiles(input: Input): Promise<Record<string, unknown>> {
  let attempted = false;
  const onDispatch = () => { attempted = true; };
  try {
    if (input.frameId !== undefined) {
      return await withFrameScope(input.tabId, input.frameId, async (scope) =>
        await withFrameReference(scope, input.backendNodeId, async (objectId) =>
          await selectFiles(input, objectId, scope.target, onDispatch,
            () => assertFrameNode(scope, objectId))));
    }
    const objectId = await resolveInput(input.tabId, input.backendNodeId);
    let operationError: unknown;
    try {
      return await selectFiles(input, objectId, { tabId: input.tabId }, onDispatch);
    } catch (error) {
      operationError = error;
      throw error;
    } finally {
      await releaseInput(input.tabId, objectId, operationError);
    }
  } catch (error) {
    throw attempted ? selectionUnconfirmed(error) : toToolError(error);
  }
}

async function releaseInput(tabId: number, objectId: string, operationError: unknown) {
  try {
    await debuggerManager.command({ tabId }, "Runtime.releaseObject", { objectId });
  } catch (error) {
    const errors = operationError === undefined ? [error] : [operationError, error];
    const details = errors.map((cause) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      return message.slice(0, FILE_ERROR_LIMIT);
    });
    throw new AggregateError(errors,
      `File input cleanup failed: ${details.join("; ")}`);
  }
}
