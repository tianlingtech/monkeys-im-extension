import { z } from "zod";
import {
  CatalogModelSchema,
  ChatModelSchema,
  MembershipTierSchema,
  PickerTieringSchema,
} from "./protocol.js";
import { pickerStartModelId } from "./monkeys/lib/chat/tiered-models.js";
import type { MonkeysApi } from "./api.js";

export const CatalogSchema = z.object({
  models: z.array(CatalogModelSchema).max(5000),
  defaultModelId: z.string(),
  viewerMembershipTier: MembershipTierSchema,
  pickerTiering: PickerTieringSchema,
  priceFactor: z.number().finite().positive(),
});

export function projectCatalog(raw: z.infer<typeof CatalogSchema>) {
  const models = raw.models.map((model) =>
    ChatModelSchema.parse({
      ...model,
      tools: model.capabilities.tools,
      vision: model.inputModalities.includes("image"),
      efforts: model.reasoningEffort?.levels ?? [],
      defaultEffort: model.reasoningEffort?.default,
      inputPrice: model.inputTokenPrice ?? null,
      outputPrice: model.outputTokenPrice ?? null,
      priceUnit: "credits / 百万 token",
    }),
  );
  return {
    models,
    defaultModelId: pickerStartModelId(raw.pickerTiering) || raw.defaultModelId,
    pickerTiering: raw.pickerTiering,
    viewerMembershipTier: raw.viewerMembershipTier,
    priceFactor: raw.priceFactor,
  };
}

export async function loadCatalog(api: MonkeysApi, signal?: AbortSignal) {
  return projectCatalog(await api.json("/api/models", CatalogSchema, { signal }));
}
