import type {
  AgentPrimaryCategory,
  ChatModelModality,
  ChatModelReasoningEffort,
  PickerMark,
} from "@/lib/db/schema";
import type { MembershipTier } from "@/lib/membership/shared";
export type ComposerModelOption = {
  active?: boolean;
  id: string;
  name: string;
  provider?: string;
  description?: string;
  providerRank?: number | null;
  contextWindow?: number;
  featured?: boolean;
  selectable: boolean;
  audienceHidden?: boolean;
  runtimeSelectable?: boolean;
  inputModalities?: ChatModelModality[];
  allowedAgentCategories?: AgentPrimaryCategory[];
  capabilities?: {
    tools?: boolean;
  };
  reasoningEffort?: ChatModelReasoningEffort | null;
  requiredMembershipTier?: MembershipTier;
  effortMembershipTiers?: Record<string, MembershipTier>;
  openRouterFree?: boolean;
  freeModelFee?: boolean;
  inputTokenPrice?: number;
  outputTokenPrice?: number;
  baseInputTokenPrice?: number;
  baseOutputTokenPrice?: number;
  pickerRank?: number | null;
  pickerMark?: PickerMark | null;
  moreModelsVisible?: boolean | null;
};
