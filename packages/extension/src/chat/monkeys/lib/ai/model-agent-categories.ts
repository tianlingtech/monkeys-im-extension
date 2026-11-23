import type { AgentModelPolicy, AgentPrimaryCategory } from "@/lib/db/schema";
type CategoryScopedModel = {
  allowedAgentCategories?: readonly AgentPrimaryCategory[] | null;
};
export function modelAllowedInAgentCategory(
  model: CategoryScopedModel | null | undefined,
  category: AgentPrimaryCategory | null | undefined,
): boolean {
  const allowed = model?.allowedAgentCategories;
  return !(category && allowed?.length) || allowed.includes(category);
}
export function filterModelsByAgentCategory<T extends CategoryScopedModel>(
  models: readonly T[],
  category: AgentPrimaryCategory | null | undefined,
): T[] {
  return models.filter((model) => modelAllowedInAgentCategory(model, category));
}
export function selectionAgentCategory(agent: {
  modelPolicy?: AgentModelPolicy | null;
  primaryCategory?: AgentPrimaryCategory | null;
}): AgentPrimaryCategory | undefined {
  return agent.modelPolicy === "any" ? (agent.primaryCategory ?? undefined) : undefined;
}
export function normalizeAllowedAgentCategories(
  value: readonly AgentPrimaryCategory[] | null | undefined,
): AgentPrimaryCategory[] | null {
  return value?.length ? [...new Set(value)] : null;
}
export function allowedAgentCategoriesField(model: CategoryScopedModel): {
  allowedAgentCategories?: AgentPrimaryCategory[];
} {
  const allowed = normalizeAllowedAgentCategories(model.allowedAgentCategories);
  return allowed ? { allowedAgentCategories: allowed } : {};
}
