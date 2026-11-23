import { applyCommission } from "./commission";
import { PLATFORM_CREDIT_USD_RATE, PLATFORM_CREDITS_PER_CENT } from "./constants";
export function formatCredits(credits: number): string {
  return Number(credits.toFixed(6)).toString();
}
export function creditsToUsdNumber(credits: number): number {
  return credits / PLATFORM_CREDIT_USD_RATE;
}
export function centsToCredits(cents: number): number {
  return cents * PLATFORM_CREDITS_PER_CENT;
}
export function creditsToCents(credits: number): number {
  return Math.round(credits / PLATFORM_CREDITS_PER_CENT);
}
export function creditsToUsd(credits: number): string {
  const usd = creditsToUsdNumber(credits);
  const abs = Math.abs(usd);
  const formatted = abs.toFixed(2);
  return usd < 0 ? `≈ -$${formatted}` : `≈ $${formatted}`;
}
export function creditsPerMillionToUsd(creditsPerMillion: number): string {
  const usdPerMillion = creditsPerMillion / PLATFORM_CREDIT_USD_RATE;
  return `≈ $${usdPerMillion.toFixed(2)} / 1M tokens`;
}
export function creditsPerSecondToUsd(creditsPerSec: number): string {
  const usdPerSec = creditsPerSec / PLATFORM_CREDIT_USD_RATE;
  const usdPerMin = usdPerSec * 60;
  return `≈ $${usdPerSec.toFixed(6)} / sec ($${usdPerMin.toFixed(4)} / min)`;
}
export function markupNetCredits(markup: number): number {
  return applyCommission(markup);
}
export function markupNetUsd(markup: number): string {
  return creditsToUsd(markupNetCredits(markup));
}
