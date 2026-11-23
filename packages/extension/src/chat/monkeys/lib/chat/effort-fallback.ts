import {
  EFFORT_TIER_REFERENCE,
  gateByMembershipTier,
  type MembershipGatedModel,
  sortEffortLevels,
} from "@/lib/membership/model-gating";
import type { MembershipTier } from "@/lib/membership/shared";
export function descendingEffortLevels(levels: readonly string[]): string[] {
  const known = levels.filter((level) => Object.hasOwn(EFFORT_TIER_REFERENCE, level));
  const unknown = levels.filter(
    (level) => !Object.hasOwn(EFFORT_TIER_REFERENCE, level),
  );
  return [...sortEffortLevels(known).toReversed(), ...unknown];
}
export function highestEffortLevel(levels: readonly string[]) {
  return sortEffortLevels(
    levels.filter((level) => Object.hasOwn(EFFORT_TIER_REFERENCE, level)),
  ).at(-1);
}
export function isEffortBelowDefault(
  effort: string | null | undefined,
  defaultEffort: string | null | undefined,
): boolean {
  return Boolean(
    effort &&
      defaultEffort &&
      effort !== defaultEffort &&
      Object.hasOwn(EFFORT_TIER_REFERENCE, effort) &&
      highestEffortLevel([effort, defaultEffort]) === defaultEffort,
  );
}
export function resolveEffortFallback({
  row,
  viewerTier,
  levels,
  effort,
}: {
  row: MembershipGatedModel;
  viewerTier: MembershipTier;
  levels: readonly string[];
  effort: string | null;
}): string | null {
  const gate = gateByMembershipTier({ row, viewerTier, effort });
  if (!effort || gate.ok || gate.subject === "model") {
    return null;
  }
  const available = levels.filter(
    (level) => gateByMembershipTier({ row, viewerTier, effort: level }).ok,
  );
  return highestEffortLevel(available) ?? available[0] ?? null;
}
