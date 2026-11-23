import { resolveSandboxVcpus } from "@/lib/agents/sandbox-resources";
import type { AgentPrimaryCategory } from "@/lib/db/schema";
export const SANDBOX_CREDITS_PER_VCPU_MINUTE = 3;
export type SandboxWindow = {
  startedAt: number;
  endedAt: number;
  endSource: "stream_end" | "now" | "last_beat" | "duration_cap" | "no_beat";
  lastBeatAt?: number;
  latestBeatAt?: number;
};
export type SandboxTimeCost = {
  minutes: number;
  vcpus: number;
  cost: number;
  window?: SandboxWindow;
};
export function sandboxCreditsPerMinute(category: AgentPrimaryCategory) {
  return resolveSandboxVcpus(category) * SANDBOX_CREDITS_PER_VCPU_MINUTE;
}
export function sandboxTimeCost(input: {
  seconds: number | null | undefined;
  category: AgentPrimaryCategory;
  window?: SandboxWindow | null;
}): SandboxTimeCost | null {
  const { seconds } = input;
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const minutes = Math.ceil(seconds / 60);
  const vcpus = resolveSandboxVcpus(input.category);
  return {
    minutes,
    vcpus,
    cost: minutes * vcpus * SANDBOX_CREDITS_PER_VCPU_MINUTE,
    ...(input.window && { window: input.window }),
  };
}
