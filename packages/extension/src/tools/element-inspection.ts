import { z } from "zod";
import type { InspectElementInputSchema } from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { withFrameScope, withFrameNode, type FrameScope } from "./frame-scope.js";
import { withFrameReference } from "./frame-references.js";
import { inspectNode, type ContentMatch } from "./element-inspection-page.js";
import { assertManagedTab } from "./tabs.js";

export type ElementInput = z.infer<typeof InspectElementInputSchema>;
const FrameSchema = z.object({ frameTree: z.object({
  frame: z.object({ id: z.string().min(1) }),
}) });
const RectSchema = z.object({ x: z.number(), y: z.number(), width: z.number(),
  height: z.number(), top: z.number(), right: z.number(),
  bottom: z.number(), left: z.number() });
export const InspectionSchema = z.object({
  tag: z.string(), role: z.string().nullable(), text: z.string(),
  value: z.string().nullable(), attrs: z.record(z.string(), z.string()),
  contentMatched: z.boolean(), textTruncated: z.boolean(),
  valueTruncated: z.boolean(),
  sensitive: z.boolean(), attached: z.literal(true), visible: z.boolean(),
  enabled: z.boolean(), rect: RectSchema,
  computedStyle: z.record(z.string(), z.string()),
  clientWidth: z.number(), clientHeight: z.number(),
  scrollWidth: z.number(), scrollHeight: z.number(),
});
export const EvaluationSchema = z.object({
  result: z.object({ value: z.unknown().optional() }).optional(),
  exceptionDetails: z.unknown().optional(),
});

export function evaluationValue(raw: unknown): unknown {
  const result = EvaluationSchema.parse(raw);
  if (result.exceptionDetails !== undefined) {
    throw new ToolError("TOOL_ERROR", "Page evaluation failed.");
  }
  return result.result?.value;
}

export async function withPageScope<T>(
  tabId: number, frameId: string | undefined,
  work: (scope: FrameScope) => Promise<T>,
): Promise<T> {
  await assertManagedTab(tabId);
  const id = frameId ?? FrameSchema.parse(await debuggerManager.send(
    tabId, "Page.getFrameTree",
  )).frameTree.frame.id;
  return await withFrameScope(tabId, id, work);
}

export async function withElement<T>(
  input: ElementInput,
  work: (scope: FrameScope, objectId: string, nativeId: number) => Promise<T>,
): Promise<T> {
  return await withPageScope(input.tabId, input.frameId, async (scope) => {
    if (input.frameId !== undefined) {
      return await withFrameReference(scope, input.backendNodeId,
        (objectId, nativeId) => work(scope, objectId, nativeId));
    }
    return await withFrameNode(scope, input.backendNodeId,
      (objectId) => work(scope, objectId, input.backendNodeId));
  });
}

export async function inspectElementValue(
  input: ElementInput, comparison?: ContentMatch,
) {
  return await withElement(input, async (scope, objectId) => {
    const value = evaluationValue(await debuggerManager.command(
      scope.target, "Runtime.callFunctionOn", {
        objectId, functionDeclaration: inspectNode.toString(), returnByValue: true,
        arguments: comparison === undefined ? [] : [{ value: comparison }],
      },
    ));
    const inspected = InspectionSchema.parse(value);
    const ax = z.object({ nodes: z.array(z.object({
      role: z.object({ value: z.string() }).optional(),
    })) }).parse(await debuggerManager.command(scope.target,
      "Accessibility.getPartialAXTree", { objectId, fetchRelatives: false }));
    return { ...inspected, role: ax.nodes[0]?.role?.value ?? inspected.role };
  });
}

export async function inspectElement(input: ElementInput) {
  return { content: JSON.stringify(await inspectElementValue(input)) };
}
