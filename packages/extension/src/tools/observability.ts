import type { z } from "zod";
import { observationPattern } from "@mie/tool-defs/schemas";

import type {
  ReadConsoleMessagesInputSchema,
  ReadNetworkRequestsInputSchema,
} from "@mie/tool-defs/schemas";

import { observationCollector } from "../observation/collector.js";
import { childSessions } from "../observation/child-sessions.js";
import type { ObservationKind } from "../observation/child-source.js";
import { networkSummary } from "../observation/events.js";

const ERROR_LEVELS = new Set(["error", "assert", "exception"]);

export async function readConsoleMessages(
  input: z.infer<typeof ReadConsoleMessagesInputSchema>,
): Promise<{ content: string }> {
  const matches = observationPattern(input.pattern, input.patternMode, true);
  const state = await observationCollector.observe(
    input.tabId, "console", input.includeSubSessions,
  );
  return state.console.read((entry) => {
    const levelMatches = !input.onlyErrors || ERROR_LEVELS.has(entry.level);
    const textMatches = matches(entry.text) || matches(entry.level);
    const sourceMatches = !input.excludeExtensions
      || !entry.url?.startsWith("chrome-extension://");
    return levelMatches && textMatches && sourceMatches
      && (input.includeSubSessions || !entry.source);
  }, input.limit, input.clear, undefined, subSessionOutput(input, "console"));
}

export async function readNetworkRequests(
  input: z.infer<typeof ReadNetworkRequestsInputSchema>,
): Promise<{ content: string }> {
  const matches = observationPattern(input.urlPattern, input.patternMode, false);
  const state = await observationCollector.observe(
    input.tabId, "network", input.includeSubSessions,
  );
  return state.network.read(
    (entry) => matches(entry.url)
      && (!input.excludeExtensions || !/^chrome-extension:\/\//i.test(entry.url))
      && (!input.excludeDataUrls || !/^data:/i.test(entry.url))
      && (!input.states || input.states.includes(entry.state))
      && (input.includeSubSessions || !entry.source),
    input.limit,
    input.clear,
    networkSummary,
    subSessionOutput(input, "network"),
  );
}

function subSessionOutput(
  input: { tabId: number; includeSubSessions: boolean }, kind: ObservationKind,
): Record<string, unknown> | undefined {
  if (!input.includeSubSessions) return undefined;
  return { subSessions: childSessions.status(input.tabId, kind),
    scope: "Root and associated child sessions; capture starts at explicit read. " +
      "Service worker association does not identify the initiating page. " +
      "Shared tab/category cache; no guaranteed prior history. " +
      "External domain or auto-attach disable can interrupt capture." };
}
