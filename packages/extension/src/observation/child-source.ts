export type ObservationKind = "console" | "network";
export const OBSERVATION_DOMAINS = {
  console: "Runtime.enable", network: "Network.enable",
};
export interface ChildSource {
  sessionId: string;
  targetId: string;
  targetType: "iframe" | "worker" | "service_worker";
  parentSessionId: string | null;
}
export interface ChildOwner {
  tabId: number;
  source: ChildSource;
}
export function ownerKey(owner: ChildOwner): string {
  return `${owner.tabId}:${owner.source.sessionId}`;
}
