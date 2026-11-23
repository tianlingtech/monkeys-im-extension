import { z } from "zod";
import type { JavascriptExecInputSchema } from "@mie/tool-defs/schemas";
import { debuggerManager } from "../debugger.js";
import { ToolError, toToolError } from "../errors.js";
import { assertManagedTab } from "./tabs.js";
import { EvaluationSchema } from "./element-inspection.js";
import { ScriptErrorSchema, scriptErrorDetails, cdpScriptError } from "./script-error.js";

type Input = z.infer<typeof JavascriptExecInputSchema>;
const POLL_INTERVAL_MS = 500;
const OutputSizeSchema = z.object({
  effectiveMaxChars: z.number().int().positive(),
  actualSerializedChars: z.number().int().nonnegative(),
  unit: z.literal("UTF-16 code units"),
});
const ResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), json: z.string().max(50_000) }),
  z.object({ ok: z.literal(false), error: z.enum([
    "ORIGIN_MISMATCH", "SCRIPT_FAILED", "SCRIPT_TIMEOUT", "OUTPUT_TOO_LARGE",
  ]), details: ScriptErrorSchema.optional(),
  outputSize: OutputSizeSchema.optional() }),
]);

export function javascriptExpression(input: Input): string {
  return `(async () => {
    if (location.origin !== ${JSON.stringify(input.expectedOrigin)}) {
      return {ok:false,error:"ORIGIN_MISMATCH"};
    }
    let timer;
    const timeout = {};
    try {
      const value = await Promise.race([
        (async () => {\n${input.code}\n})(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(timeout), ${input.timeoutMs});
        })
      ]);
      const json = JSON.stringify(value === undefined ? null : value);
      if (typeof json !== "string") return {ok:false,error:"SCRIPT_FAILED"};
      return json.length > ${input.maxChars}
        ? {ok:false,error:"OUTPUT_TOO_LARGE",outputSize:{
          effectiveMaxChars:${input.maxChars},actualSerializedChars:json.length,
          unit:"UTF-16 code units"}} : {ok:true,json};
    } catch (error) {
      return error === timeout ? {ok:false,error:"SCRIPT_TIMEOUT"}
        : {ok:false,error:"SCRIPT_FAILED",details:(${scriptErrorDetails.toString()})(error)};
    } finally { clearTimeout(timer); }
  })()`;
}

export async function javascriptExec(input: Input, budgetMs = 30_000) {
  await assertManagedTab(input.tabId);
  const started = Date.now();
  const budgetEnd = started + budgetMs - 1000;
  if (input.untilTruthyMs === undefined) {
    return output(await runOnce(input, budgetEnd));
  }
  const deadline = Math.min(started + input.untilTruthyMs, budgetEnd);
  for (;;) {
    const value = await runOnce(input, budgetEnd);
    const matched = Boolean(value);
    if (matched || Date.now() >= deadline) {
      return output(value,
        { matched, timedOut: !matched, elapsedMs: Date.now() - started });
    }
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(POLL_INTERVAL_MS, deadline - Date.now())));
  }
}

function output(value: unknown, wait: Record<string, unknown> = {}) {
  return { content: JSON.stringify({ value, ...wait,
    redacted: false, world: "MAIN" }) };
}

async function runOnce(input: Input, budgetEnd: number): Promise<unknown> {
  const tab = await chrome.tabs.get(input.tabId);
  if (!tab.url || new URL(tab.url).origin !== input.expectedOrigin) {
    throw new ToolError("TOOL_ERROR", "ORIGIN_MISMATCH.");
  }
  const timeoutMs = Math.min(input.timeoutMs, Math.max(1, budgetEnd - Date.now()));
  const started = performance.now();
  const timing = () => ({ effectiveTimeoutMs: timeoutMs,
    elapsedMs: Math.round(performance.now() - started) });
  let raw: unknown;
  try {
    raw = await debuggerManager.send(input.tabId, "Runtime.evaluate", {
      expression: javascriptExpression({ ...input, timeoutMs }),
      awaitPromise: true, returnByValue: true, timeout: timeoutMs,
    });
  } catch (error) {
    const failure = toToolError(error);
    throw new ToolError(failure.code,
      `${failure.message} ${JSON.stringify(timing())} ` +
      "Side effects are not rolled back.", { cause: error });
  }
  const evaluated = EvaluationSchema.parse(raw);
  if (evaluated.exceptionDetails !== undefined) {
    throw scriptFailure("SCRIPT_FAILED", cdpScriptError(evaluated.exceptionDetails));
  }
  const result = ResultSchema.parse(evaluated.result?.value);
  if (!result.ok) {
    if (result.error === "OUTPUT_TOO_LARGE") {
      const diagnostic = result.outputSize === undefined ? ""
        : ` ${JSON.stringify(result.outputSize)}`;
      throw new ToolError("TOOL_ERROR", `OUTPUT_TOO_LARGE.${diagnostic} ` +
        "Return selected fields or a smaller page of results. " +
        "Side effects are not rolled back.");
    }
    throw scriptFailure(result.error,
      result.error === "SCRIPT_TIMEOUT" ? timing() : result.details);
  }
  return JSON.parse(result.json);
}

function scriptFailure(code: string,
  details?: z.infer<typeof ScriptErrorSchema>
    | { effectiveTimeoutMs: number; elapsedMs: number }) {
  const diagnostic = details === undefined ? "" : ` ${JSON.stringify(details)}`;
  return new ToolError("TOOL_ERROR",
    `${code}.${diagnostic} Side effects are not rolled back.`);
}
