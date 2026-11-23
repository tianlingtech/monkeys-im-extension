import { SELLER_PAYOUT_FRACTION } from "./constants";
export function applyCommission(
  markupValue: number,
  payoutFraction = SELLER_PAYOUT_FRACTION,
): number {
  if (!Number.isFinite(payoutFraction) || payoutFraction < 0 || payoutFraction > 1) {
    throw new Error("invalid_seller_payout_fraction");
  }
  return markupValue * payoutFraction;
}
