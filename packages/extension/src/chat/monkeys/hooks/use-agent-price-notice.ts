export type AgentPriceNotice = { changed: boolean; acknowledge: () => void };
export function useAgentPriceNotice(
  _agent?: string,
  _scope?: string,
): AgentPriceNotice {
  return { changed: false, acknowledge: () => {} };
}
