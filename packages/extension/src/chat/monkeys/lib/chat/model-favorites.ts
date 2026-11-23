import { z } from "zod";
export const MODEL_FAVORITE_LIMIT = 10;
export const modelFavoriteIdsSchema = z
  .array(z.string().min(1).max(256))
  .max(MODEL_FAVORITE_LIMIT)
  .refine((ids) => new Set(ids).size === ids.length);
export const modelFavoritesResponseSchema = z.object({
  ids: modelFavoriteIdsSchema,
});
export const modelFavoritePatchSchema = z
  .object({ modelId: z.string().min(1).max(256), favorite: z.boolean() })
  .strict();
