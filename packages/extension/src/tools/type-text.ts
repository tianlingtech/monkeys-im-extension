import { z } from "zod";
import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { evaluationValue, withElement, withPageScope } from "./element-inspection.js";
import { assertFrameNode, releaseFrameNode, type FrameScope } from "./frame-scope.js";
import { showActivity } from "./visual-feedback.js";

const FocusResultSchema = z.union([
  z.object({ error: z.string().max(300) }),
  z.object({ tag: z.string().max(30), type: z.string().max(30).optional(),
    label: z.string().max(100).optional() }),
]);
type TextTarget = { tag: string; type?: string; label?: string; ref?: number };

export function prepareTextFocus(this: HTMLElement | null, targeted = false) {
  const target = targeted ? this : null;
  if (target && (!target.isConnected || target.ownerDocument !== document)) {
    return { error: "Text target is stale or belongs to another frame." };
  }
  const activeElement = () => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };
  const node = target ?? activeElement();
  if (!(node instanceof HTMLElement)) return { error: "No editable element has focus." };
  const input = node instanceof HTMLInputElement;
  const textarea = node instanceof HTMLTextAreaElement;
  const textInput = input && ["text", "search", "url", "tel", "email", "password",
    "number"].includes(node.type);
  if ((!textInput && !textarea && !node.isContentEditable)
    || ((input || textarea) && (node.disabled || node.readOnly))
    || node.matches(":disabled") || node.closest("[inert]")) {
    return { error: "Text target is not editable. Use an editable ref or focus it first." };
  }
  if (target) target.focus({ preventScroll: true });
  const active = activeElement();
  if (active !== node && !(node.isContentEditable && active && node.contains(active))) {
    return { error: "Text target did not receive focus. No text was inserted." };
  }
  const label = (node.getAttribute("aria-label") || node.getAttribute("placeholder")
    || node.getAttribute("name") || node.id || "").slice(0, 100);
  return { tag: node.tagName.toLowerCase(), ...(input ? { type: node.type } : {}),
    ...(label ? { label } : {}) };
}

class MissingTextFocus extends ToolError {
  public constructor(message: string) { super("TOOL_ERROR", message); }
}

function checkFocus(raw: unknown): TextTarget {
  const result = FocusResultSchema.parse(evaluationValue(raw));
  if ("error" in result) throw new MissingTextFocus(result.error);
  return result;
}

export async function typeText(input: {
  tabId: number; backendNodeId?: number; frameId?: string; text: string;
}): Promise<Record<string, unknown>> {
  await showActivity(input.tabId);
  if (input.backendNodeId !== undefined) {
    await withElement({ ...input, backendNodeId: input.backendNodeId },
      async (scope, objectId) => {
        await assertFrameNode(scope, objectId);
        checkFocus(await debuggerManager.command(scope.target,
          "Runtime.callFunctionOn", { objectId,
            functionDeclaration: prepareTextFocus.toString(),
            arguments: [{ value: true }], returnByValue: true }));
        await debuggerManager.command(scope.target, "Input.insertText", {
          text: input.text,
        });
      });
    return { inserted: input.text.length };
  }
  const target = await insertAfterFocusSettles(input.tabId, input.text);
  return { inserted: input.text.length, target };
}

const ActiveObjectSchema = z.object({ result: z.object({
  objectId: z.string().min(1).optional(),
}) });
const FocusedNodeSchema = z.object({ node: z.object({
  nodeName: z.string(), frameId: z.string().min(1).optional(),
  backendNodeId: z.number().int().positive().optional(),
}) });
const MAX_FOCUS_DEPTH = 32;
const FOCUS_SETTLE_MS = 250;
const FOCUS_POLL_MS = 25;

async function insertAfterFocusSettles(
  tabId: number, text: string,
): Promise<TextTarget> {
  const deadline = Date.now() + FOCUS_SETTLE_MS;
  for (;;) {
    try {
      return await insertFocusedText(tabId, text);
    } catch (error) {
      const remaining = deadline - Date.now();
      if (!(error instanceof MissingTextFocus) || remaining <= 0) throw error;
      await new Promise((resolve) => setTimeout(resolve,
        Math.min(FOCUS_POLL_MS, remaining)));
    }
  }
}

async function insertFocusedText(tabId: number, text: string): Promise<TextTarget> {
  let frameId: string | undefined;
  for (let depth = 0; depth < MAX_FOCUS_DEPTH; depth += 1) {
    const next = await withPageScope(tabId, frameId, async (scope) =>
      await withActiveNode(scope, async (objectId) => {
        const { node } = FocusedNodeSchema.parse(await debuggerManager.command(
          scope.target, "DOM.describeNode", { objectId },
        ));
        if (["IFRAME", "FRAME"].includes(node.nodeName)) {
          if (!node.frameId || node.frameId === scope.frameId) {
            throw new ToolError("TOOL_ERROR", "Focused frame is unavailable.");
          }
          return node.frameId;
        }
        const target = checkFocus(await debuggerManager.command(scope.target,
          "Runtime.callFunctionOn", { objectId,
            functionDeclaration: prepareTextFocus.toString(), returnByValue: true }));
        await debuggerManager.command(scope.target, "Input.insertText", { text });
        // Frame refs are issued opaque ids, so only main-frame nodes expose a ref.
        return { ...target, ...(frameId === undefined && node.backendNodeId
          ? { ref: node.backendNodeId } : {}) };
      }));
    if (typeof next !== "string") return next;
    frameId = next;
  }
  throw new ToolError("TOOL_ERROR", "Focused frame nesting exceeded the limit.");
}

async function withActiveNode<T>(
  scope: FrameScope, work: (objectId: string) => Promise<T>,
): Promise<T> {
  const raw = await debuggerManager.command(scope.target, "Runtime.evaluate", {
    contextId: scope.contextId, expression: "(() => { let node = document.activeElement; " +
      "while (node?.shadowRoot?.activeElement) node = node.shadowRoot.activeElement; " +
      "return node; })()",
  });
  const objectId = ActiveObjectSchema.parse(raw).result.objectId;
  if (!objectId) throw new MissingTextFocus("No editable element has focus.");
  let operationError: unknown;
  try {
    await assertFrameNode(scope, objectId);
    return await work(objectId);
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    await releaseFrameNode(scope, objectId, operationError);
  }
}
