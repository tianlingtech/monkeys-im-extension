export const membershipTiers = ["plus", "pro", "ultra"] as const;
export const allMembershipTiers = ["free", ...membershipTiers] as const;
export const MEMBERSHIP_TEST_TIER_DEFAULT = "default";
export const membershipPlanStorageGroups = [
  "base",
  "flexible",
  "productivity",
  ...membershipTiers,
] as const;
const legacyMembershipTierByGroup = {
  base: "plus",
  flexible: "pro",
  productivity: "ultra",
} as const;
export type PaidMembershipTier = (typeof membershipTiers)[number];
export type MembershipTier = "free" | PaidMembershipTier;
export type MembershipPlanGroup = PaidMembershipTier;
export type MembershipPlanStorageGroup = (typeof membershipPlanStorageGroups)[number];
export type MembershipPlanKey = string;
export type MembershipInterval = "month" | "year";
export const membershipTierRank: Record<MembershipTier, number> = {
  free: 0,
  plus: 1,
  pro: 2,
  ultra: 3,
};
export const membershipTierSuggestedMonthlyCredits: Record<PaidMembershipTier, number> =
  {
    plus: 20000,
    pro: 80000,
    ultra: 200000,
  };
export function compareMembershipTier(
  left: MembershipTier,
  right: MembershipTier,
): number {
  return membershipTierRank[left] - membershipTierRank[right];
}
export function isMembershipTier(value: string): value is MembershipTier {
  return value === "free" || membershipTiers.some((tier) => tier === value);
}
export function isPaidMembershipTier(value: string): value is PaidMembershipTier {
  return membershipTiers.some((tier) => tier === value);
}
export function membershipTierForStoredPlanGroup(
  value: string,
): PaidMembershipTier | null {
  if (isPaidMembershipTier(value)) {
    return value;
  }
  return (
    legacyMembershipTierByGroup[value as keyof typeof legacyMembershipTierByGroup] ??
    null
  );
}
export const membershipPlanKeyPattern = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PLAN_KEY_SUFFIX_LENGTH = 6;
export function mintMembershipPlanKey(tier: PaidMembershipTier): string {
  const suffix = Math.random()
    .toString(36)
    .slice(2, 2 + PLAN_KEY_SUFFIX_LENGTH)
    .padEnd(PLAN_KEY_SUFFIX_LENGTH, "0");
  return `${tier}-${suffix}`;
}
