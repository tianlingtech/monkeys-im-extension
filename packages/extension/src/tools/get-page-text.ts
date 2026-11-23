import { z } from "zod";
import type { GetPageTextInputSchema } from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { ToolError, toToolError } from "../errors.js";

import { PageTextSchema, EvaluationSchema, pageText } from "./page-text.js";
import { getFrameText } from "./iframe-text.js";

function renderText(page: z.infer<typeof PageTextSchema>, maxChars: number): string {
  const header = `Title: ${page.title}\nURL: ${page.url}\n`
    + `Source: ${page.sourceTag}\n\n`;
  const complete = header + page.text;
  if (complete.length <= maxChars) return complete;
  const notice = "\n[Truncated: output exceeded maxChars.]";
  const available = maxChars - header.length - notice.length;
  if (available < 0) {
    throw new ToolError("TOOL_ERROR", "Page headers exceed maxChars; increase it.");
  }
  return header + page.text.slice(0, available) + notice;
}

export async function getPageText(
  input: z.infer<typeof GetPageTextInputSchema>,
): Promise<Record<string, unknown>> {
  try {
    if (input.includeFrames) return await getFrameText(input.tabId, input.maxChars);
    const response = EvaluationSchema.parse(await debuggerManager.send<unknown>(
      input.tabId, "Runtime.evaluate", {
        expression: `(${pageText.toString()})()`,
        returnByValue: true,
      },
    ));
    if (response.exceptionDetails !== undefined) {
      const details = response.exceptionDetails;
      const reason = details.exception?.description ?? details.text ?? "Unknown error";
      throw new ToolError("TOOL_ERROR", `Page text evaluation failed: ${reason}`, {
        cause: details,
      });
    }
    const page = PageTextSchema.parse(response.result?.value);
    return { content: renderText(page, input.maxChars) };
  } catch (error) {
    throw toToolError(error);
  }
}
