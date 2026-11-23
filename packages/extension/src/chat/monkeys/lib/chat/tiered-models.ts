export type TieredModel = {
  id: string;
  featured?: boolean;
  requiredMembershipTier?: MembershipTier;
  pickerRank?: number | null;
  moreModelsVisible?: boolean | null;
  pickerMark?: PickerMark | null;
};
type CategoryScopedPickerModel = {
  id: string;
  allowedAgentCategories?: readonly AgentPrimaryCategory[] | null;
};
export type PickerTiering = {
  moreModelIds?: string[];
  defaultId: string;
  featuredIds: string[];
  showcaseIds: string[];
  userDefaultId?: string;
  userDefaultLockedId?: string;
};
export function pickerTieringForAgentCategory(
  tiering: PickerTiering,
  models: readonly CategoryScopedPickerModel[],
  agentCategory: AgentPrimaryCategory | null | undefined,
): PickerTiering {
  const offered = (id: string | undefined) =>
    modelAllowedInAgentCategory(
      models.find((model) => model.id === id),
      agentCategory,
    );
  if (offered(tiering.userDefaultId) && offered(tiering.userDefaultLockedId)) {
    return tiering;
  }
  const { userDefaultId, userDefaultLockedId, ...rest } = tiering;
  return {
    ...rest,
    ...(userDefaultId && offered(userDefaultId) ? { userDefaultId } : {}),
    ...(userDefaultLockedId && offered(userDefaultLockedId)
      ? { userDefaultLockedId }
      : {}),
  };
}
export function pickerStartModelId(tiering: PickerTiering): string {
  return tiering.userDefaultId ?? tiering.defaultId;
}
export function pickerStartModelIdForAgent(
  tiering: PickerTiering,
  models: readonly CategoryScopedPickerModel[],
  agent: Parameters<typeof selectionAgentCategory>[0] | null | undefined,
): string {
  return pickerStartModelId(
    pickerTieringForAgentCategory(
      tiering,
      models,
      agent ? selectionAgentCategory(agent) : undefined,
    ),
  );
}
function availableFirst<T extends TieredModel>(
  models: readonly T[],
  viewerTier?: MembershipTier,
): T[] {
  if (!viewerTier) {
    return [...models];
  }
  const available: T[] = [];
  const locked: T[] = [];
  for (const model of models) {
    const requiredTier = model.requiredMembershipTier ?? "free";
    if (compareMembershipTier(viewerTier, requiredTier) >= 0) {
      available.push(model);
    } else {
      locked.push(model);
    }
  }
  return [...available, ...locked];
}
export function comparePickerTail(left: TieredModel, right: TieredModel): number {
  const tierOrder = compareMembershipTier(
    left.requiredMembershipTier ?? "free",
    right.requiredMembershipTier ?? "free",
  );
  if (tierOrder !== 0) {
    return tierOrder;
  }
  const leftRank = left.pickerRank ?? null;
  const rightRank = right.pickerRank ?? null;
  if (leftRank !== rightRank) {
    if (leftRank === null) {
      return 1;
    }
    if (rightRank === null) {
      return -1;
    }
    return leftRank - rightRank;
  }
  return left.id.localeCompare(right.id);
}
export function sortPickerTail<T extends TieredModel>(models: readonly T[]): T[] {
  return [...models].sort(comparePickerTail);
}
export function splitPickerModels<T extends TieredModel>(
  models: readonly T[],
  options: {
    defaultId?: string | null;
    suggestedId?: string | null;
    tiering?: PickerTiering;
    viewerMembershipTier?: MembershipTier;
  } = {},
): {
  head: T[];
  tail: T[];
} {
  const base = splitBasePickerModels(models, options);
  const pick = (id: string | undefined) =>
    id ? models.filter((model) => model.id === id) : [];
  const userDefault = pick(options.tiering?.userDefaultId);
  const lockedUserDefault = pick(options.tiering?.userDefaultLockedId);
  const promoted = promotedModels(models, options.suggestedId);
  if (
    promoted.length === 0 &&
    userDefault.length === 0 &&
    lockedUserDefault.length === 0
  ) {
    return base;
  }
  const [first, ...restHead] = base.head;
  const isDefault = first !== undefined && first.id === base.defaultId;
  const leadIds = new Set<string>();
  const lead = [
    ...userDefault,
    ...(isDefault ? [first] : []),
    ...lockedUserDefault,
    ...promoted,
  ].filter((model) => {
    if (leadIds.has(model.id)) {
      return false;
    }
    leadIds.add(model.id);
    return true;
  });
  return {
    head: [
      ...lead,
      ...(isDefault ? restHead : base.head).filter((model) => !leadIds.has(model.id)),
    ],
    tail: base.tail.filter((model) => !leadIds.has(model.id)),
  };
}
function promotedModels<T extends TieredModel>(
  models: readonly T[],
  suggestedId: string | null | undefined,
): T[] {
  const suggested = suggestedId
    ? models.filter((model) => model.id === suggestedId)
    : [];
  const marked = (mark: PickerMark) =>
    sortPickerTail(
      models.filter((model) => model.pickerMark === mark && model.id !== suggestedId),
    );
  return [...suggested, ...marked("hot"), ...marked("new")];
}
function splitBasePickerModels<T extends TieredModel>(
  models: readonly T[],
  options: {
    defaultId?: string | null;
    tiering?: PickerTiering;
    viewerMembershipTier?: MembershipTier;
  },
): {
  head: T[];
  tail: T[];
  defaultId?: string;
} {
  const modelsById = new Map(models.map((model) => [model.id, model]));
  const tierDefaultId = options.tiering?.defaultId ?? options.defaultId;
  const defaultModel = tierDefaultId ? modelsById.get(tierDefaultId) : undefined;
  let head: T[];
  if (options.tiering) {
    const seen = new Set<string>();
    const configured = [
      ...(defaultModel ? [defaultModel] : []),
      ...options.tiering.featuredIds.flatMap((id) => {
        const model = modelsById.get(id);
        return model ? [model] : [];
      }),
    ].filter((model) => {
      if (seen.has(model.id)) {
        return false;
      }
      seen.add(model.id);
      return true;
    });
    const showcase = options.tiering.showcaseIds.flatMap((id) => {
      const model = modelsById.get(id);
      if (!model || seen.has(id)) {
        return [];
      }
      seen.add(id);
      return [model];
    });
    const fallback =
      configured.length === 0 && options.defaultId
        ? modelsById.get(options.defaultId)
        : undefined;
    head = [
      ...availableFirst(
        fallback ? [fallback] : configured,
        options.viewerMembershipTier,
      ),
      ...(fallback ? [] : showcase),
    ];
  } else {
    const featured = models.filter(
      (model) => model.featured === true && model.id !== defaultModel?.id,
    );
    head = availableFirst(
      defaultModel ? [defaultModel, ...featured] : featured,
      options.viewerMembershipTier,
    );
  }
  const headIds = new Set(head.map((model) => model.id));
  return {
    defaultId: defaultModel?.id,
    head,
    tail:
      options.tiering?.moreModelIds === undefined
        ? availableFirst(
            sortPickerTail(
              models.filter(
                (model) => !headIds.has(model.id) && model.moreModelsVisible !== false,
              ),
            ),
            options.viewerMembershipTier,
          )
        : options.tiering.moreModelIds.flatMap((id) => {
            const model = modelsById.get(id);
            return model &&
              !headIds.has(id) &&
              (options.viewerMembershipTier === undefined ||
                compareMembershipTier(
                  model.requiredMembershipTier ?? "free",
                  options.viewerMembershipTier,
                ) <= 0)
              ? [model]
              : [];
          }),
  };
}
export type TieredModelsState = {
  expanded: boolean;
  stickyIds: readonly string[] | null;
};
export const INITIAL_TIERED_STATE: TieredModelsState = {
  expanded: false,
  stickyIds: null,
};
export function computeHeadIds(
  models: readonly TieredModel[],
  pinnedIds: readonly string[],
): string[] {
  const pinned = new Set(pinnedIds);
  return models
    .filter((model) => model.featured === true || pinned.has(model.id))
    .map((model) => model.id);
}
function headIdSet(
  models: readonly TieredModel[],
  pinnedIds: readonly string[],
  state: TieredModelsState,
): Set<string> {
  return new Set(state.stickyIds ?? computeHeadIds(models, pinnedIds));
}
export function computeTieredVisible<T extends TieredModel>(
  models: readonly T[],
  pinnedIds: readonly string[],
  state: TieredModelsState,
): {
  visible: T[];
  hiddenCount: number;
} {
  const head = headIdSet(models, pinnedIds, state);
  if (state.expanded) {
    const headModels = models.filter((model) => head.has(model.id));
    const tail = models.filter((model) => !head.has(model.id));
    return { visible: [...headModels, ...tail], hiddenCount: 0 };
  }
  const pinned = new Set(pinnedIds);
  const visible = models.filter((model) => head.has(model.id) || pinned.has(model.id));
  return { visible, hiddenCount: models.length - visible.length };
}
export function collapseTieredState(
  models: readonly TieredModel[],
  pinnedIds: readonly string[],
): TieredModelsState {
  return { expanded: false, stickyIds: computeHeadIds(models, pinnedIds) };
}
export function seedTieredState(
  models: readonly TieredModel[],
  pinnedIds: readonly string[],
): TieredModelsState {
  if (models.length === 0) {
    return INITIAL_TIERED_STATE;
  }
  return { expanded: false, stickyIds: computeHeadIds(models, pinnedIds) };
}
export function tieredCatalogKey(models: readonly TieredModel[]): string {
  return models
    .map((model) => (model.featured === true ? `${model.id}*` : model.id))
    .join("\n");
}
export function toggleTieredState(
  models: readonly TieredModel[],
  pinnedIds: readonly string[],
  state: TieredModelsState,
): TieredModelsState {
  if (state.expanded) {
    return collapseTieredState(models, pinnedIds);
  }
  const head = headIdSet(models, pinnedIds, state);
  const pinned = new Set(pinnedIds);
  const frozen = models
    .filter((model) => head.has(model.id) || pinned.has(model.id))
    .map((model) => model.id);
  return { expanded: true, stickyIds: frozen };
}
import {
  modelAllowedInAgentCategory,
  selectionAgentCategory,
} from "@/lib/ai/model-agent-categories";
import type { AgentPrimaryCategory, PickerMark } from "@/lib/db/schema";
import { compareMembershipTier, type MembershipTier } from "@/lib/membership/shared";
