import { z } from "zod";
import { InputFileMetadataSchema, MAX_INPUT_FILES } from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { EvaluationSchema } from "./page-text.js";

const FILE_ERROR_LIMIT = 400;
export const FileSchema = InputFileMetadataSchema.extend({
  type: z.string().max(256), lastModified: z.number().int(),
});
export const FileStateSchema = z.object({
  connected: z.boolean(), disabled: z.boolean(), multiple: z.boolean(),
  directory: z.boolean(), fileCount: z.number().int().nonnegative(),
  files: z.array(FileSchema).max(MAX_INPUT_FILES),
});
export const FileStateResultSchema = z.union([FileStateSchema, z.object({ error: z.string() })]);

export function inputState(
  this: HTMLInputElement, clear: boolean, limit: number, requireDocument: boolean,
) {
  if (requireDocument && (!this.isConnected || this.ownerDocument !== document)) {
    return { error: "Node is stale or belongs to another frame." };
  }
  if (this.tagName?.toLowerCase() !== "input" || this.type !== "file") {
    return { error: "Target must be input[type=file]." };
  }
  if (clear) {
    if (!this.isConnected || this.matches(":disabled") || this.webkitdirectory) {
      return { error: "File input is disconnected, disabled or directory-only." };
    }
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
      ?.set;
    if (!setter) return { error: "Native file value setter is unavailable." };
    setter.call(this, "");
    this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  }
  const list = this.files;
  return {
    connected: this.isConnected, disabled: this.matches(":disabled"),
    multiple: this.multiple, directory: this.webkitdirectory,
    fileCount: list?.length ?? 0,
    files: Array.from({ length: Math.min(list?.length ?? 0, limit) }, (_, index) => {
      const file = list![index]!;
      return {
        name: file.name, size: file.size, type: file.type,
        lastModified: file.lastModified,
      };
    }),
  };
}

export async function readFileState(
  target: chrome.debugger.Debuggee, objectId: string, clear = false,
  requireDocument = false,
) {
  const response = EvaluationSchema.parse(await debuggerManager.command(
    target, "Runtime.callFunctionOn", {
      objectId, functionDeclaration: inputState.toString(),
      arguments: [{ value: clear }, { value: MAX_INPUT_FILES },
        ...(requireDocument ? [{ value: true }] : [])], returnByValue: true,
    },
  ));
  if (response.exceptionDetails) {
    const details = response.exceptionDetails;
    const reason = details.exception?.description ?? details.text ?? "Unknown error";
    throw new ToolError("TOOL_ERROR",
      `File input evaluation failed: ${reason.slice(0, FILE_ERROR_LIMIT)}`, {
        cause: details,
      });
  }
  const state = FileStateResultSchema.parse(response.result?.value);
  if ("error" in state) throw new ToolError("TOOL_ERROR", state.error);
  return state;
}


export function matchesFiles(
  state: { fileCount: number; files: readonly { name: string; size: number }[] }
    | { error: string },
  expected: readonly { name: string; size: number }[],
): boolean {
  return !("error" in state) && state.fileCount === expected.length
    && state.files.length === expected.length
    && state.files.every((file, index) => file.name === expected[index]?.name
      && file.size === expected[index]?.size);
}
