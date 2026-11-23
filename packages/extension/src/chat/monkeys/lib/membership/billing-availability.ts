type MembershipBillingPlan = {
  selectable?: boolean;
  prices: {
    month: {
      available: boolean;
    };
    year: {
      available: boolean;
    };
  };
};
type MembershipUpgradeStatus = {
  billingAvailable?: boolean;
  membership: {
    effective: boolean;
    grant?: unknown;
    stripeEntitled?: boolean;
  };
};
export function isStripeEntitledMembership(status: MembershipUpgradeStatus): boolean {
  if (typeof status.membership.stripeEntitled === "boolean") {
    return status.membership.stripeEntitled;
  }
  return status.membership.effective && !status.membership.grant;
}
export function isMembershipBillingAvailable({
  plans,
  webhookConfigured,
}: {
  plans: readonly MembershipBillingPlan[];
  webhookConfigured: boolean;
}): boolean {
  return (
    webhookConfigured &&
    plans.some(
      (plan) =>
        plan.selectable !== false &&
        (plan.prices.month.available || plan.prices.year.available),
    )
  );
}
export function canShowMembershipUpgrade(
  status: MembershipUpgradeStatus | undefined,
): boolean {
  return status?.billingAvailable === true && !isStripeEntitledMembership(status);
}
