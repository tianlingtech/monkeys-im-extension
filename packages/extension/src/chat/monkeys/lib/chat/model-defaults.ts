import { z } from "zod";
import { multimediaCapabilities } from "@/lib/ai/multimedia/types";
export const modelDefaultKinds = ["chat", ...multimediaCapabilities] as const;
export type ModelDefaultKind = (typeof modelDefaultKinds)[number];
export type ModelDefaults = Partial<Record<ModelDefaultKind, string>>;
const modelIdSchema = z.string().min(1).max(256);
export const modelDefaultsSchema = z
  .object({
    chat: modelIdSchema.optional(),
    image: modelIdSchema.optional(),
    video: modelIdSchema.optional(),
    audio: modelIdSchema.optional(),
    music: modelIdSchema.optional(),
    song: modelIdSchema.optional(),
    tts: modelIdSchema.optional(),
  })
  .strip();
export const modelDefaultsResponseSchema = z.object({
  defaults: modelDefaultsSchema,
  locked: modelDefaultsSchema.optional().default({}),
});
export const modelDefaultPutSchema = z
  .object({
    kind: z.enum(modelDefaultKinds),
    modelId: modelIdSchema.nullable(),
  })
  .strict();
export type ModelDefaultPut = z.infer<typeof modelDefaultPutSchema>;
export function parseStoredModelDefaults(value: unknown): ModelDefaults {
  const parsed = modelDefaultsSchema.safeParse(value ?? {});
  if (!parsed.success) {
    return {};
  }
  const { song, ...canonical } = parsed.data;
  const music = canonical.music ?? song;
  return music ? { ...canonical, music } : canonical;
}
export function applyModelDefaultPut(
  stored: unknown,
  put: ModelDefaultPut,
): ModelDefaults {
  const kind = put.kind === "song" ? "music" : put.kind;
  const { [kind]: _removed, ...rest } = parseStoredModelDefaults(stored);
  return put.modelId ? { ...rest, [kind]: put.modelId } : rest;
}
