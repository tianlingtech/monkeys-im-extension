import { z } from "zod";
import {
  PASSWORD_ERROR_MESSAGES, PasswordInputResultSchema,
} from "@mie/tool-defs/schemas";
import type { ToolResponseFrame } from "@mie/tool-defs/native-protocol";

const ResultSchema = z.object({
  type: z.literal("tool_response"), payload: PasswordInputResultSchema,
});
const ErrorSchema = z.object({
  type: z.literal("tool_response"),
  error: z.object({ code: z.enum([
    "INVALID_SECRET_SOURCE", "SECRET_TARGET_MISMATCH", "SECRET_INPUT_FAILED",
  ]) }),
});

export function passwordResponse(
  raw: unknown, id: string, backendNodeId: number,
): ToolResponseFrame {
  const success = ResultSchema.safeParse(raw);
  if (success.success && success.data.payload.backendNodeId === backendNodeId) {
    return { id, type: "tool_response", payload: { ok: true, backendNodeId } };
  }
  const failure = ErrorSchema.safeParse(raw);
  const code = failure.success ? failure.data.error.code : "SECRET_INPUT_FAILED";
  return { id, type: "tool_response", error: {
    code, message: PASSWORD_ERROR_MESSAGES[code],
  } };
}
