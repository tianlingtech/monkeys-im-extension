import { z } from "zod";
import type { MonkeysApi } from "./api.js";
import { MembershipTierSchema } from "./protocol.js";
import {
  modelFavoritePatchSchema,
  modelFavoritesResponseSchema,
} from "./monkeys/lib/chat/model-favorites.js";
import {
  modelDefaultPutSchema,
  modelDefaultsResponseSchema,
} from "./monkeys/lib/chat/model-defaults.js";

export const BalanceSchema = z.object({
  totalBalance: z.number().finite(),
  available: z.number().finite().nullable(),
  buckets: z.object({
    event: z.number().finite(),
    daily: z.number().finite(),
    monthly: z.number().finite(),
    addon: z.number().finite(),
    free: z.number().finite(),
  }),
  monthlyDailyDispensed: z.number().finite(),
});
export const MembershipSchema = z.object({
  billingAvailable: z.boolean().optional(),
  viewerMembershipTier: MembershipTierSchema.optional(),
  freeDailyRefresh: z.object({ grant: z.number().finite() }).optional(),
  membership: z.object({
    effective: z.boolean(),
    stripeEntitled: z.boolean().optional(),
    grant: z.object({ tier: MembershipTierSchema }).optional(),
  }),
});

export const RESOURCE_SCHEMAS = {
  favorites: modelFavoritesResponseSchema,
  defaults: modelDefaultsResponseSchema,
  balance: BalanceSchema,
  membership: MembershipSchema,
} as const;
export type ChatResource = keyof typeof RESOURCE_SCHEMAS;
const ENDPOINTS: Record<ChatResource, string> = {
  favorites: "/api/model-favorites",
  defaults: "/api/model-defaults",
  balance: "/api/credits/balance",
  membership: "/api/membership/status",
};

export async function requestResource(
  api: MonkeysApi,
  resource: ChatResource,
  method: "GET" | "PATCH" | "PUT",
  raw?: unknown,
): Promise<unknown> {
  if (method === "GET") {
    if (raw !== undefined) throw new Error("GET does not accept a request body.");
    return api.json(ENDPOINTS[resource], RESOURCE_SCHEMAS[resource] as z.ZodType);
  }
  const body =
    resource === "favorites" && method === "PATCH"
      ? modelFavoritePatchSchema.parse(raw)
      : resource === "defaults" && method === "PUT"
        ? modelDefaultPutSchema.parse(raw)
        : undefined;
  if (!body) throw new Error("This resource operation is not allowed.");
  return api.json(ENDPOINTS[resource], RESOURCE_SCHEMAS[resource] as z.ZodType, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
