import type { z } from "zod";
import type { ObservationHistoryInputSchema } from "@mie/tool-defs/schemas";
import { observationHistory } from "../observation/history-store.js";

export async function handleObservationHistory(
  input: z.infer<typeof ObservationHistoryInputSchema>,
): Promise<{ content: string }> {
  const result = input.action === "read" ? await observationHistory.read(input)
    : input.action === "configure" ? await observationHistory.configure(input.enabled!)
    : input.action === "clear" ? await observationHistory.clear()
    : await observationHistory.status();
  return { content: JSON.stringify(result) };
}
