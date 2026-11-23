import { PLATFORM_LLM_PRICE_FACTOR } from "@/lib/billing/constants";
export function toRawLlmCost(
  effectiveCost: number,
  priceFactor = PLATFORM_LLM_PRICE_FACTOR,
): number {
  return effectiveCost / priceFactor;
}
