import { z } from "zod";
const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  deepseek: "DeepSeek",
  moonshotai: "MoonshotAI",
  minimax: "MiniMax",
  "z-ai": "Z.ai",
  "x-ai": "SpaceXAI",
  "ibm-granite": "IBM",
  qwen: "Qwen",
  mistralai: "Mistral",
  meta: "Meta",
  "meta-llama": "Meta",
  nvidia: "NVIDIA",
  microsoft: "Microsoft",
  amazon: "Amazon",
  cohere: "Cohere",
  bytedance: "ByteDance",
  "bytedance-seed": "ByteDance Seed",
};
export function providerDisplayName(id: string): string {
  const slug = id.replace(/^~/, "");
  const key = slug.toLowerCase();
  return Object.hasOwn(PROVIDER_NAMES, key)
    ? PROVIDER_NAMES[key]!
    : slug
        .split("-")
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(" ") || id;
}
export function providerGroupId(id: string): string {
  return id === "meta-llama" ? "meta" : id;
}
export function normalizeProviderIds(ids: readonly string[]): string[] {
  return [...new Set(ids.map(providerGroupId))];
}
export const featuredProviderIdsSchema = z
  .array(z.string().min(1).max(32))
  .max(1000)
  .refine((ids) => new Set(ids).size === ids.length);
export const providerOrderInputSchema = z
  .object({
    orderedIds: featuredProviderIdsSchema,
    previousIds: featuredProviderIdsSchema,
  })
  .strict();
export const providerOrderResponseSchema = z.object({
  orderedIds: featuredProviderIdsSchema,
});
export type ModelProvider = {
  id: string;
  name: string;
  rank: number | null;
  count: number;
};
export function modelProviders(
  models: readonly {
    id: string;
    provider?: string;
    providerRank?: number | null;
  }[],
  featuredIds?: readonly string[],
): ModelProvider[] {
  const groups = new Map<string, ModelProvider>();
  const featured = featuredIds ? normalizeProviderIds(featuredIds) : undefined;
  for (const model of models) {
    const id = providerGroupId(model.provider ?? model.id.split("/")[0] ?? model.id);
    const previous = groups.get(id);
    const rank = featured ? featured.indexOf(id) : (model.providerRank ?? -1);
    const bestRank = Math.min(
      previous?.rank ?? Number.MAX_SAFE_INTEGER,
      rank >= 0 ? rank : Number.MAX_SAFE_INTEGER,
    );
    groups.set(id, {
      id,
      name: providerDisplayName(id),
      rank: bestRank === Number.MAX_SAFE_INTEGER ? null : bestRank,
      count: (previous?.count ?? 0) + 1,
    });
  }
  return [...groups.values()].sort(
    (a, b) =>
      (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) ||
      a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
      a.id.localeCompare(b.id, "en"),
  );
}
export function providerOrderMatches(
  before: readonly string[],
  previous: readonly string[],
) {
  return (
    before.length === previous.length &&
    before.every((id, index) => id === previous[index])
  );
}
