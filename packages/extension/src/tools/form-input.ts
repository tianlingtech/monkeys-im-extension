import { z } from "zod";
import type { FormInputInputSchema } from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { ToolError, toToolError } from "../errors.js";
import { assertFrameNode, withFrameScope } from "./frame-scope.js";
import { withFrameReference } from "./frame-references.js";
import { showActivity } from "./visual-feedback.js";

type FormInput = z.infer<typeof FormInputInputSchema>;
type FormValue = NonNullable<FormInput["value"]>;
const requested = (input: FormInput): FormValue => input.clear ? "" : input.value!;
const ResolvedNodeSchema = z.object({
  object: z.object({ objectId: z.string().min(1) }),
});
const ResultSchema = z.union([
  z.object({ error: z.enum([
    "stale", "sensitive", "option", "boolean", "radio", "checked", "file",
    "setter", "unsupported", "evaluation",
  ]) }),
  z.object({ checked: z.boolean() }),
  z.object({ matched: z.boolean() }),
]);
const FORM_ERRORS = {
  stale: "Node is stale or belongs to another frame.",
  sensitive: "Sensitive form fields are unavailable.",
  option: "No option matched the requested value.",
  boolean: 'Expected true, false, "true", or "false".',
  radio: "Cannot uncheck a radio; select another radio in the group instead.",
  checked: "Click did not set the requested checked state; the control may block changes.",
  file: "Use set_input_files for file inputs.",
  setter: "Native value setter is unavailable.",
  unsupported: "Target does not support form input.",
  evaluation: "Form value evaluation failed. Page exception details are hidden.",
} as const;
const EvaluationSchema = z.object({
  result: z.object({ value: z.unknown().optional() }).optional(),
  exceptionDetails: z.object({
    text: z.string().optional(),
    exception: z.object({ description: z.string().optional() }).optional(),
  }).optional(),
});

function setFormValue(
  this: HTMLElement, value: FormValue, requireDocument = false,
) {
  if (requireDocument && (!this.isConnected || this.ownerDocument !== document)) {
    return { error: "stale" };
  }
  const tag = this.tagName.toLowerCase();
  if (tag === "select") {
    const select = this as HTMLSelectElement;
    const options = Array.from(select.options);
    const option = options.find((item) => item.value === String(value)
      || item.textContent?.trim() === String(value));
    if (!option) {
      return { error: "option" };
    }
    select.value = option.value;
  } else if (tag === "input" || tag === "textarea") {
    const input = this as HTMLInputElement;
    if (tag === "input" && ["checkbox", "radio"].includes(input.type)) {
      if (![true, false, "true", "false"].includes(value as boolean | string)) {
        return { error: "boolean" };
      }
      const checked = value === true || value === "true";
      if (input.checked !== checked) input.click();
      if (input.checked !== checked) {
        const error = input.type === "radio" && !checked ? "radio" : "checked";
        return { error };
      }
      return { checked: input.checked };
    }
    if (tag === "input" && input.type === "file") {
      return { error: "file" };
    }
    const prototype = tag === "textarea"
      ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (!setter) return { error: "setter" };
    setter.call(this, String(value));
  } else if (this.isContentEditable) {
    this.textContent = String(value);
  } else {
    return { error: "unsupported" };
  }
  const read = () => ["select", "input", "textarea"].includes(tag)
    ? (this as HTMLInputElement).value : this.textContent ?? "";
  const applied = read();
  this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
  return { matched: read() === applied };
}

function labelText(label: HTMLElement, control: HTMLElement, omitOptions: boolean) {
  if (!omitOptions || label === control || !label.contains(control)) {
    return label.textContent;
  }
  const range = label.ownerDocument.createRange();
  range.selectNodeContents(label);
  range.setEndBefore(control);
  const before = range.toString();
  range.selectNodeContents(label);
  range.setStartAfter(control);
  return before + " " + range.toString();
}

function sensitiveFormControl(
  this: HTMLElement, readLabel: typeof labelText,
): boolean {
  const credentials = /password|passwd|secret|token|credential|api.?key|session/i;
  const codes = /otp|one.?time|(?:auth|verification|security)[-_ ]?code|credit.?card|cc-/i;
  if (this.matches('input[type="password"],input[type="hidden"]')) return true;

  const field = this as HTMLInputElement;
  const tag = this.tagName.toLowerCase();
  const name = this.getAttribute("name");
  const savedKeySelect = tag === "select" && name === "apiKeyId";
  const publicIdentity = savedKeySelect ? /^api[ _-]?key[ _-]?id$/i
    : tag === "input" && field.type === "text" ? /^token[ _-]?name$/i
    : tag === "input" && field.type === "number"
      ? /^(?:context[ _-]?window(?:\s*\(tokens?\)|[ _-]?tokens?)?|max[ _-]?tokens|上下文窗口\s*[(（]tokens?[)）])$/i
      : undefined;
  const labelledBy = (this.getAttribute("aria-labelledby") ?? "").split(/\s+/)
    .filter(Boolean).map((id) => this.ownerDocument.getElementById(id));
  const labels = [...labelledBy, ...Array.from(field.labels ?? [])]
    .map((label) => label ? readLabel(label, this, savedKeySelect) : null);
  const withoutPublicIdentity = (part: string | null) =>
    part && !publicIdentity?.test(part.trim()) ? part : "";
  const identity = [
    withoutPublicIdentity(this.id), withoutPublicIdentity(name),
    this.getAttribute("autocomplete"),
    ...[this.getAttribute("aria-label"), this.getAttribute("placeholder"), ...labels]
      .map(withoutPublicIdentity),
  ].join(" ");
  return credentials.test(identity) || codes.test(identity);
}

function setterDeclaration(): string {
  return `function(value, requireDocument) {
    try {
      if ((${sensitiveFormControl.toString()}).call(this, ${labelText.toString()})) {
        return { error: "sensitive" };
      }
      return (${setFormValue.toString()}).call(this, value, requireDocument);
    } catch {
      return { error: "evaluation" };
    }
  }`;
}

async function callSetter(
  target: chrome.debugger.Debuggee, objectId: string, value: FormValue,
  requireDocument = false,
) {
  const response = EvaluationSchema.parse(await debuggerManager.command<unknown>(
    target, "Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: setterDeclaration(),
      arguments: [{ value }, ...(requireDocument ? [{ value: true }] : [])],
      returnByValue: true, silent: true,
    },
  ));
  if (response.exceptionDetails !== undefined) {
    throw new ToolError("TOOL_ERROR",
      "Form value evaluation failed. Page exception details are hidden.");
  }
  const parsed = ResultSchema.safeParse(response.result?.value);
  if (!parsed.success) throw new ToolError("TOOL_ERROR", "Invalid form input result.");
  const result = parsed.data;
  if ("error" in result) throw new ToolError("TOOL_ERROR", FORM_ERRORS[result.error]);
  return result;
}

export async function formInput(input: FormInput): Promise<Record<string, unknown>> {
  try {
    await showActivity(input.tabId);
    if (input.frameId !== undefined) return await setFrameValue(input);
    const { tabId, backendNodeId } = input;
    const value = requested(input);
    await debuggerManager.send(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId });
    const { object } = ResolvedNodeSchema.parse(await debuggerManager.send<unknown>(
      tabId, "DOM.resolveNode", { backendNodeId },
    ));
    const result = await callRootSetter(tabId, object.objectId, value);
    const status = "checked" in result
      ? `checked=${result.checked}` : `matched=${result.matched}`;
    return { content: `Set [ref_${backendNodeId}] ${status}` };
  } catch (error) {
    throw toToolError(error);
  }
}

async function callRootSetter(
  tabId: number, objectId: string, value: FormValue,
) {
  try {
    return await callSetter({ tabId }, objectId, value);
  } finally {
    await debuggerManager.send(tabId, "Runtime.releaseObject", { objectId });
  }
}

async function setFrameValue(input: FormInput): Promise<Record<string, unknown>> {
  return await withFrameScope(input.tabId, input.frameId!, async (scope) =>
    await withFrameReference(scope, input.backendNodeId, async (objectId) => {
      await debuggerManager.command(scope.target,
        "DOM.scrollIntoViewIfNeeded", { objectId });
      await assertFrameNode(scope, objectId);
      const result = await callSetter(scope.target, objectId, requested(input), true);
      const status = "checked" in result
        ? `checked=${result.checked}` : `matched=${result.matched}`;
      return { content: `Frame: ${JSON.stringify(scope.frameId)}\n` +
        `Set [ref_${input.backendNodeId}] ${status}` };
    }));
}
