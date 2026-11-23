import { z } from "zod";
import { MAX_INPUT_FILES, type PreparedFileInputInputSchema }
  from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { EvaluationSchema } from "./page-text.js";
import { FileStateSchema, FileStateResultSchema, inputState, matchesFiles }
  from "./file-input-state.js";
import { observeFileInput } from "./file-input-observer.js";

const FILE_EVENT_LIFETIME_MS = 25_000;
const FILE_ERROR_LIMIT = 400;
const ObjectSchema = z.object({ objectId: z.string().min(1) });
const ProbeEvaluationSchema = EvaluationSchema.extend({
  result: z.object({ objectId: z.string().optional(), value: z.unknown().optional() })
    .optional(),
});
const EvidenceSchema = z.object({
  current: FileStateResultSchema, matched: FileStateSchema.nullable(),
  connected: z.boolean(), observationError: z.string().max(400).nullable(),
});
type Input = z.infer<typeof PreparedFileInputInputSchema>;
type Evidence = z.infer<typeof EvidenceSchema>;

export function selectionUnconfirmed(error: unknown) {
  const detail = error instanceof Error ? error.message : String(error);
  return new ToolError("TOOL_ERROR", "FILE_SELECTION_UNCONFIRMED. " +
    "The page may already have processed the selection. Inspect its state " +
    `before retrying; do not retry automatically. ${detail.slice(0, FILE_ERROR_LIMIT)}`,
  { cause: error });
}

async function evaluate(
  target: chrome.debugger.Debuggee, params: Record<string, unknown>,
) {
  const raw = ProbeEvaluationSchema.parse(await debuggerManager.command(
    target, "Runtime.callFunctionOn", params,
  ));
  if (raw.exceptionDetails) {
    throw new ToolError("TOOL_ERROR", "File event observation evaluation failed.");
  }
  return raw.result;
}

async function install(input: Input, objectId: string, target: chrome.debugger.Debuggee) {
  const result = await evaluate(target, { objectId,
    functionDeclaration: "function(limit, lifetime, expected) { return ("
      + observeFileInput.toString() + ").call(this, limit, lifetime, expected, "
      + inputState.toString() + ", " + matchesFiles.toString() + "); }",
    arguments: [{ value: MAX_INPUT_FILES }, { value: FILE_EVENT_LIFETIME_MS },
      { value: input.verifiedFiles }],
  });
  return ObjectSchema.parse(result).objectId;
}

function result(input: Input, evidence: Evidence) {
  const current = evidence.current;
  const retained = evidence.connected && matchesFiles(current, input.verifiedFiles);
  const matched = evidence.matched;
  const files = retained && !("error" in current) ? current.files
    : matched && matchesFiles(matched, input.verifiedFiles) ? matched.files : undefined;
  if (!files) {
    throw new ToolError("TOOL_ERROR", "File selection did not match the prechecked " +
      `files. ${evidence.observationError ?? "No matching delivery evidence."}`);
  }
  const inputState = !evidence.connected ? "removed" : retained ? "retained"
    : !("error" in current) && current.fileCount === 0 ? "cleared" : "changed";
  return { content: JSON.stringify({ backendNodeId: input.backendNodeId,
    ...(input.frameId === undefined ? {} : { frameId: input.frameId }),
    files, cleared: false, verification: retained ? "current-state" : "trusted-event",
    inputState,
    ...(evidence.observationError ? { observationError: evidence.observationError } : {}),
  }) };
}

export async function selectWithEvidence(
  input: Input, objectId: string, target: chrome.debugger.Debuggee,
  onDispatch: () => void,
) {
  const probeId = await install(input, objectId, target);
  let operationError: unknown;
  try {
    onDispatch();
    await debuggerManager.command(target, "DOM.setFileInputFiles", {
      objectId, files: input.files,
    });
    const evidence = EvidenceSchema.parse((await evaluate(target, {
      objectId: probeId, functionDeclaration: "function() { return this.finish(); }",
      returnByValue: true,
    }))?.value);
    return result(input, evidence);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    await releaseProbe(target, probeId, operationError);
  }
}

async function releaseProbe(
  target: chrome.debugger.Debuggee, objectId: string, operationError: unknown,
) {
  const errors: unknown[] = operationError === undefined ? [] : [operationError];
  try {
    await evaluate(target, { objectId,
      functionDeclaration: "function() { this.dispose(); }", returnByValue: true });
  } catch (error) { errors.push(error); }
  try {
    await debuggerManager.command(target, "Runtime.releaseObject", { objectId });
  } catch (error) { errors.push(error); }
  if (errors.length > (operationError === undefined ? 0 : 1)) {
    throw new AggregateError(errors, "File event observation cleanup failed. " +
      "Selection may already have reached the page; inspect it before retrying. " +
      errors.map(error => (error instanceof Error ? error.message : String(error))
        .slice(0, FILE_ERROR_LIMIT)).join("; "));
  }
}
