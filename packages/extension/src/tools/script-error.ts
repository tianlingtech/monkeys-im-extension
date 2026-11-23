import { z } from "zod";

export const ScriptErrorSchema = z.object({
  name: z.string().max(128),
  message: z.string().max(2000),
  stack: z.string().max(4000),
  truncated: z.boolean(),
  extractionFailed: z.boolean(),
});

export function scriptErrorDetails(error: unknown) {
  let extractionFailed = false;
  const field = (key: string): string => {
    try {
      const value = error !== null && (typeof error === "object"
        || typeof error === "function")
        ? (error as Record<string, unknown>)[key] : undefined;
      return typeof value === "string" ? value : "";
    } catch {
      extractionFailed = true;
      return "[Unavailable: error property access failed]";
    }
  };
  const name = field("name") || "ThrownValue";
  const message = field("message") || (error === null ? "null"
    : ["string", "number", "boolean", "undefined", "bigint", "symbol"]
      .includes(typeof error) ? String(error) : "Non-Error value thrown.");
  const stack = field("stack");
  return { name: name.slice(0, 128), message: message.slice(0, 2000),
    stack: stack.slice(0, 4000), extractionFailed,
    truncated: name.length > 128 || message.length > 2000 || stack.length > 4000 };
}

const ExceptionSchema = z.object({
  text: z.string().optional(),
  exception: z.object({
    className: z.string().optional(), description: z.string().optional(),
  }).optional(),
});

export function cdpScriptError(raw: unknown) {
  const detail = ExceptionSchema.parse(raw);
  const description = detail.exception?.description ?? detail.text ?? "Script failed.";
  return scriptErrorDetails({ name: detail.exception?.className ?? "Error",
    message: description.split("\n", 1)[0], stack: description });
}
