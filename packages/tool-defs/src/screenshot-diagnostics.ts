import { z } from "zod";
import { ProfileNameSchema } from "./profiles.js";

export const ScreenshotDiagnosticStatusSchema = z.enum([
  "saved", "pending", "unavailable",
]);
export const ScreenshotDiagnosticMetadataSchema = z.object({
  diagnosticId: z.uuid().optional(),
  diagnosticStatus: ScreenshotDiagnosticStatusSchema,
}).strict().refine((value) => value.diagnosticStatus === "unavailable"
  || value.diagnosticId !== undefined, "Available diagnostics require an id.");
export type ScreenshotDiagnosticMetadata =
  z.infer<typeof ScreenshotDiagnosticMetadataSchema>;

export const ScreenshotDiagnosticsInputSchema = z.object({
  profile: ProfileNameSchema.optional(),
  action: z.enum(["read", "clear"]).default("read"),
  diagnosticId: z.uuid().optional(),
  tabId: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(150).optional(),
}).strict().superRefine((value, context) => {
  if (value.action !== "clear") return;
  for (const field of ["diagnosticId", "tabId", "limit"] as const) {
    if (value[field] !== undefined) context.addIssue({ code: "custom", path: [field],
      message: "Filters are only valid for read." });
  }
});
