import { z } from "zod";
import { ProfileNameSchema } from "./profiles.js";

export const MAX_PASSWORD_BYTES = 4096;
export const PASSWORD_ERROR_MESSAGES = {
  INVALID_SECRET_SOURCE: "Password source is not authorized or is invalid.",
  SECRET_TARGET_MISMATCH: "Password target does not match the authorized page.",
  SECRET_INPUT_FAILED: "Password input failed; its outcome may be unknown.",
} as const;
export type PasswordErrorCode = keyof typeof PASSWORD_ERROR_MESSAGES;

const OriginSchema = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) && url.origin === value;
  } catch {
    return false;
  }
}, "Use an exact HTTP(S) origin.");
const PathnameSchema = z.string().min(1).max(4096).refine((value) => {
  try {
    const url = new URL(value, "https://mie.invalid");
    return url.origin === "https://mie.invalid" && url.pathname === value
      && url.search === "" && url.hash === "";
  } catch {
    return false;
  }
}, "Use an exact pathname.");

export const PasswordGrantSchema = z.object({
  profile: ProfileNameSchema.optional(),
  filePath: z.string().min(1).max(4096).startsWith("/")
    .refine((value) => !value.includes("\0")),
  expectedOrigin: OriginSchema,
  expectedPathname: PathnameSchema,
}).strict();

export const PasswordGrantsSchema = z.object({
  version: z.literal(1),
  grants: z.array(PasswordGrantSchema).max(16),
}).strict();

export const SetPasswordFromFileInputSchema = PasswordGrantSchema.extend({
  tabId: z.number().int().positive(),
  backendNodeId: z.number().int().positive(),
}).strict();

export const PreparedPasswordInputSchema = SetPasswordFromFileInputSchema
  .omit({ filePath: true, profile: true }).extend({
    secret: z.string().min(1).max(MAX_PASSWORD_BYTES).refine((value) =>
      !value.includes("\0") && new TextEncoder().encode(value).length
        <= MAX_PASSWORD_BYTES),
  }).strict();

export const PasswordInputResultSchema = z.object({
  ok: z.literal(true),
  backendNodeId: z.number().int().positive(),
}).strict();
