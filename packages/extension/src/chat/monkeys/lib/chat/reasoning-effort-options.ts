import type { ChatModelReasoningEffort } from "@/lib/db/schema";
export type ReasoningEffortByModel = Record<string, ChatModelReasoningEffort | null>;
export function reasoningEffortForModel(
  catalog: ReasoningEffortByModel | undefined,
  modelId: string | null | undefined,
): ChatModelReasoningEffort | null {
  return catalog?.[modelId ?? ""] ?? null;
}
export function selectableEffortLevels({
  catalog,
  modelId,
}: {
  catalog: ReasoningEffortByModel | undefined;
  modelId: string | null | undefined;
}): string[] {
  return reasoningEffortForModel(catalog, modelId)?.levels ?? [];
}
