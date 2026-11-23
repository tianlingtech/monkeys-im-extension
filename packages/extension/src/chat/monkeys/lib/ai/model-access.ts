import type { ProviderAvailability } from "@/lib/ai/model-providers/contracts";
import { allMembershipTiers, type MembershipTier } from "@/lib/membership/shared";
export const modelAccessTiers = ["none", ...allMembershipTiers] as const;
export type ModelAccessTier = "none" | MembershipTier;
export function isModelUserEnabled(row: {
  minMembershipTier?: string | null;
  providerAvailability?: ProviderAvailability;
}): boolean {
  return (
    row.minMembershipTier !== "none" && row.providerAvailability?.available !== false
  );
}
export function isModelRuntimeEnabled(row: {
  status: string;
  minMembershipTier?: string | null;
  providerAvailability?: ProviderAvailability;
}): boolean {
  return (
    (row.status === "active" || row.status === "delisted") && isModelUserEnabled(row)
  );
}
