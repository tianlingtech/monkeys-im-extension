import type { AgentPrimaryCategory } from "@/lib/db/schema";
export type SandboxVcpus = 1 | 2 | 4;
export function resolveSandboxVcpus(category: AgentPrimaryCategory): SandboxVcpus {
  if (category === "videos" || category === "3d") {
    return 4;
  }
  if (category === "slides" || category === "images") {
    return 2;
  }
  return 1;
}
