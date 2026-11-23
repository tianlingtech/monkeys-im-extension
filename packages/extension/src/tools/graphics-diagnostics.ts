import { z } from "zod";
import { GraphicsDiagnosticsInputSchema, GraphicsDiagnosticsResultSchema,
  GRAPHICS_SCAN_LIMIT } from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { withPageScope, evaluationValue } from "./element-inspection.js";
import { validateFrameScope } from "./frame-scope.js";
import { readGraphics } from "./graphics-diagnostics-page.js";

export async function graphicsDiagnostics(
  input: z.infer<typeof GraphicsDiagnosticsInputSchema>, budgetMs = 30_000,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  return await withPageScope(input.tabId, input.frameId, async (scope) => {
    const remaining = budgetMs - (Date.now() - started) - 1000;
    if (remaining <= 0)
      throw new ToolError("TIMEOUT", "Graphics diagnostic budget exhausted.");
    const raw = await debuggerManager.command(scope.target, "Runtime.evaluate", {
      contextId: scope.contextId, returnByValue: true,
      timeout: Math.min(5000, remaining),
      expression: `(${readGraphics.toString()})(${input.maxCanvases},${GRAPHICS_SCAN_LIMIT})`,
    });
    const value = evaluationValue(raw);
    const parsed = GraphicsDiagnosticsResultSchema.safeParse({
      ...(value !== null && typeof value === "object" && !Array.isArray(value) ? value : {}),
      frameId: scope.frameId,
    });
    if (!parsed.success || parsed.data.canvases.length > input.maxCanvases)
      throw new ToolError("TOOL_ERROR", "Invalid graphics diagnostic result.");
    await validateFrameScope(scope);
    return { content: JSON.stringify(parsed.data) };
  });
}
