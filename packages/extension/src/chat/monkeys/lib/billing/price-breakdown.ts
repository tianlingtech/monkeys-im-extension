import { resolveSandboxVcpus } from "@/lib/agents/sandbox-resources";
import type { AgentPrimaryCategory } from "@/lib/db/schema";
import { toRawLlmCost } from "./pricing";
import { SANDBOX_CREDITS_PER_VCPU_MINUTE } from "./sandbox-time";
export type PriceBreakdownRow = {
  input: number;
  output: number;
};
export type PriceBreakdown = {
  freeModelFee?: boolean;
  ownerRun?: boolean;
  platformPercent: number;
  model: PriceBreakdownRow;
  platform: PriceBreakdownRow;
  agent?: PriceBreakdownRow & {
    percent: number;
  };
  total: PriceBreakdownRow;
  sandbox?: {
    vcpus: number;
    creditsPerMinute: number;
  };
};
export function buildPriceBreakdown({
  inputTokenPrice,
  outputTokenPrice,
  priceFactor,
  agentMarkupPercent,
}: {
  inputTokenPrice: number;
  outputTokenPrice: number;
  priceFactor: number;
  agentMarkupPercent?: number | null;
}): PriceBreakdown {
  const rawInput = toRawLlmCost(inputTokenPrice, priceFactor);
  const rawOutput = toRawLlmCost(outputTokenPrice, priceFactor);
  const platform = {
    input: inputTokenPrice - rawInput,
    output: outputTokenPrice - rawOutput,
  };
  const agent =
    agentMarkupPercent == null
      ? undefined
      : {
          percent: agentMarkupPercent,
          input: 0,
          output: (rawOutput * Math.max(0, agentMarkupPercent)) / 100,
        };
  return {
    platformPercent: Math.round((priceFactor - 1) * 100),
    model: { input: rawInput, output: rawOutput },
    platform,
    ...(agent && { agent }),
    total: {
      input: inputTokenPrice,
      output: outputTokenPrice + (agent?.output ?? 0),
    },
  };
}
export function resolveComposerPriceBreakdown({
  model,
  priceFactor,
  entity,
  sandboxCharged = true,
}: {
  model?: {
    inputTokenPrice?: number;
    outputTokenPrice?: number;
    freeModelFee?: boolean;
  } | null;
  priceFactor?: number | null;
  entity?: {
    hostingMode?: string;
    outputMarkupPercent?: number;
    viewerIsOwner?: boolean;
    primaryCategory?: AgentPrimaryCategory;
  } | null;
  sandboxCharged?: boolean;
}): PriceBreakdown | null {
  if (
    !model ||
    model.inputTokenPrice == null ||
    model.outputTokenPrice == null ||
    priceFactor == null ||
    !(priceFactor > 0)
  ) {
    return null;
  }
  if (entity?.hostingMode === "external_endpoint") {
    return null;
  }
  if (entity && entity.outputMarkupPercent == null) {
    return null;
  }
  const sandboxVcpus =
    sandboxCharged && entity?.hostingMode === "platform_llm" && entity.primaryCategory
      ? resolveSandboxVcpus(entity.primaryCategory)
      : null;
  return {
    ...(model.freeModelFee && { freeModelFee: true }),
    ...(entity?.viewerIsOwner && !model.freeModelFee && { ownerRun: true }),
    ...(sandboxVcpus && {
      sandbox: {
        vcpus: sandboxVcpus,
        creditsPerMinute: sandboxVcpus * SANDBOX_CREDITS_PER_VCPU_MINUTE,
      },
    }),
    ...buildPriceBreakdown({
      inputTokenPrice: model.inputTokenPrice,
      outputTokenPrice: model.outputTokenPrice,
      priceFactor,
      agentMarkupPercent: entity ? entity.outputMarkupPercent : undefined,
    }),
  };
}
