import { isModelUserEnabled } from "@/lib/ai/model-access";
import type { MembershipTier } from "@/lib/membership/shared";
import { compareMembershipTier, isMembershipTier } from "@/lib/membership/shared";
export const EFFORT_TIER_REFERENCE: Readonly<Record<string, MembershipTier>> = {
  none: "free",
  minimal: "free",
  low: "free",
  medium: "free",
  high: "free",
  xhigh: "pro",
  max: "ultra",
  ultra: "ultra",
};
const effortLevelRank = new Map(
  Object.keys(EFFORT_TIER_REFERENCE).map((level, index) => [level, index]),
);
export function sortEffortLevels(levels: Iterable<string>): string[] {
  return [...levels].sort(
    (left, right) =>
      (effortLevelRank.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (effortLevelRank.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
}
export type MembershipGatedModel = {
  id?: string;
  minMembershipTier?: string | null;
  effortMembershipTiers?: Record<string, string> | null;
  reasoningEffort?: {
    levels: string[];
    default?: string;
  } | null;
};
export function requiredTierForModel(row: MembershipGatedModel): MembershipTier {
  return row.minMembershipTier && isMembershipTier(row.minMembershipTier)
    ? row.minMembershipTier
    : "free";
}
function levelOwnTier(row: MembershipGatedModel, level: string): MembershipTier {
  const configured = row.effortMembershipTiers?.[level];
  return configured && isMembershipTier(configured)
    ? configured
    : (EFFORT_TIER_REFERENCE[level] ?? requiredTierForModel(row));
}
export function requiredTierForEffort(
  row: MembershipGatedModel,
  level: string,
): MembershipTier {
  const modelTier = requiredTierForModel(row);
  const effortTier = levelOwnTier(row, level);
  return compareMembershipTier(modelTier, effortTier) >= 0 ? modelTier : effortTier;
}
export function effortTierEditorDisplay(
  row: MembershipGatedModel,
  level: string,
): {
  defaultTier: MembershipTier;
  effectiveTier: MembershipTier;
} {
  const inheritedOverrides = Object.fromEntries(
    Object.entries(row.effortMembershipTiers ?? {}).filter(
      ([overrideLevel]) => overrideLevel !== level,
    ),
  );
  return {
    defaultTier: requiredTierForEffort(
      { ...row, effortMembershipTiers: inheritedOverrides },
      level,
    ),
    effectiveTier: requiredTierForEffort(row, level),
  };
}
export function effectiveEffortTiers(
  row: MembershipGatedModel,
): Record<string, MembershipTier> {
  return Object.fromEntries(
    (row.reasoningEffort?.levels ?? []).map((level) => [
      level,
      requiredTierForEffort(row, level),
    ]),
  );
}
export function effortLevelTiers(
  row: MembershipGatedModel,
): Record<string, MembershipTier> {
  return Object.fromEntries(
    (row.reasoningEffort?.levels ?? []).map((level) => [
      level,
      levelOwnTier(row, level),
    ]),
  );
}
export function requiredTierForAgentDefault(
  row: MembershipGatedModel,
  agent: {
    hostingMode?: string;
    modelPolicy?: string;
  },
): MembershipTier {
  if (agent.hostingMode === "external_endpoint") {
    return "free";
  }
  if (agent.modelPolicy === "any" || agent.modelPolicy === "none") {
    return "free";
  }
  const effort = row.reasoningEffort?.default ?? null;
  return effort ? requiredTierForEffort(row, effort) : requiredTierForModel(row);
}
export function requiredTierForAgentAccess(
  rowsById: ReadonlyMap<string, MembershipGatedModel>,
  agent: {
    hostingMode?: string;
    modelPolicy?: string;
    upstreamModelId?: string;
  },
): MembershipTier {
  const id = agent.upstreamModelId;
  const row = rowsById.get(id ?? "") ?? { id };
  if (
    agent.modelPolicy !== "any" &&
    agent.modelPolicy !== "none" &&
    agent.hostingMode !== "external_endpoint" &&
    !isModelUserEnabled(row)
  ) {
    return "ultra";
  }
  return requiredTierForAgentDefault(row, agent);
}
export type MembershipTierGateResult =
  | {
      ok: true;
    }
  | {
      ok: false;
      subject: "model" | "effort";
      requiredTier: MembershipTier;
    };
export function gateByMembershipTier({
  viewerTier,
  row,
  effort,
}: {
  viewerTier: MembershipTier;
  row: MembershipGatedModel;
  effort?: string | null;
}): MembershipTierGateResult {
  const modelTier = requiredTierForModel(row);
  if (compareMembershipTier(viewerTier, modelTier) < 0) {
    return { ok: false, subject: "model", requiredTier: modelTier };
  }
  if (effort) {
    const effortTier = requiredTierForEffort(row, effort);
    if (compareMembershipTier(viewerTier, effortTier) < 0) {
      return { ok: false, subject: "effort", requiredTier: effortTier };
    }
  }
  return { ok: true };
}
