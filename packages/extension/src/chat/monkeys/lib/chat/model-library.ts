import type { ComposerModelOption } from "@/components/model-picker/agent-model-select";
import { providerDisplayName, providerGroupId } from "@/lib/chat/model-providers";
import type { MembershipTier } from "@/lib/membership/shared";
export type ModelLibraryFilter = {
  query: string;
  provider: string;
  favoritesOnly: boolean;
  capabilities: ModelLibraryCapability[];
  membership: MembershipTier[];
};
export const modelLibraryCapabilities = ["image", "audio", "video", "file"] as const;
export type ModelLibraryCapability = (typeof modelLibraryCapabilities)[number];
export function libraryModels(options: readonly ComposerModelOption[]) {
  return options.filter(
    (model) => model.active !== false && model.selectable && !model.audienceHidden,
  );
}
export function modelProvider(model: ComposerModelOption) {
  return model.provider ?? model.id.split("/")[0] ?? model.id;
}
export function modelDescription(model: ComposerModelOption) {
  const text = model.description?.trim();
  return text ? text : null;
}
export function filterLibraryModels(
  models: readonly ComposerModelOption[],
  filter: ModelLibraryFilter,
  favorites: readonly string[],
) {
  const terms = filter.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const ids = new Set(favorites);
  return models
    .filter((model) => {
      const provider = modelProvider(model);
      const haystack =
        `${model.name} ${model.id} ${provider} ${providerDisplayName(provider)}`.toLocaleLowerCase();
      return (
        terms.every((term) => haystack.includes(term)) &&
        (!filter.provider ||
          providerGroupId(provider) === providerGroupId(filter.provider)) &&
        (!filter.favoritesOnly || ids.has(model.id)) &&
        (filter.capabilities.length === 0 ||
          filter.capabilities.some((capability) =>
            model.inputModalities?.includes(capability),
          )) &&
        (filter.membership.length === 0 ||
          filter.membership.includes(model.requiredMembershipTier ?? "free"))
      );
    })
    .sort(
      (a, b) =>
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        a.id.localeCompare(b.id, "en"),
    );
}
