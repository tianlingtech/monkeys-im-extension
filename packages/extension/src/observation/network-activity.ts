import { z } from "zod";
import { redactUrl } from "./url-redaction.js";
import { observationPattern } from "@mie/tool-defs/schemas";
import { ToolError } from "../errors.js";

const EventSchema = z.object({ requestId: z.string().min(1),
  type: z.string().optional(),
  frameId: z.string().optional(), loaderId: z.string().optional(),
  request: z.object({ url: z.string() }).optional() });
const NavigationSchema = z.object({ frame: z.object({
  id: z.string().min(1), loaderId: z.string(), parentId: z.string().optional(),
}) });
const MAX_INFLIGHT = 10_000;
const PENDING_LIMIT = 10;
const PENDING_URL_LIMIT = 512;
const PENDING_TYPE_LIMIT = 64;
type Request = {
  url: string; type?: string; frameId?: string; loaderId?: string; startedAt: number;
};
export type IdleExclusions = {
  excludeResourceTypes?: string[]; excludeUrlPatterns?: string[];
};

export class NetworkActivity {
  private readonly inflight = new Map<string, Request>();
  private changedAt = Date.now();
  private navigatedAt = 0;
  private overflow = false;
  private readonly listeners = new Set<(before?: Request, after?: Request) => void>();

  public collect(method: string, params: unknown): void {
    if (method === "Page.frameNavigated") {
      this.navigate(params);
      return;
    }
    if (!["Network.requestWillBeSent", "Network.responseReceived",
      "Network.loadingFinished", "Network.loadingFailed"].includes(method)) return;
    const event = EventSchema.parse(params);
    const before = this.inflight.get(event.requestId);
    let after: Request | undefined;
    if (method === "Network.requestWillBeSent") {
      if (/^https?:/.test(event.request?.url ?? "")) {
        after = { url: redactUrl(event.request!.url), type: event.type,
          frameId: event.frameId, loaderId: event.loaderId, startedAt: Date.now() };
      }
    } else if (method === "Network.responseReceived") {
      if (!before) return;
      after = { ...before, type: event.type ?? before.type };
    }
    if (after) {
      if (!before && this.inflight.size >= MAX_INFLIGHT) this.overflow = true;
      else this.inflight.set(event.requestId, after);
    } else this.inflight.delete(event.requestId);
    if (!before && !after) return;
    this.changedAt = Date.now();
    for (const listener of this.listeners) listener(before, after);
  }

  private navigate(params: unknown): void {
    const { frame } = NavigationSchema.parse(params);
    for (const [id, request] of this.inflight) {
      if (request.loaderId && request.loaderId !== frame.loaderId
        && (frame.parentId === undefined || request.frameId === frame.id)) {
        this.inflight.delete(id);
      }
    }
    this.navigatedAt = Date.now();
  }

  public watch(exclusions: IdleExclusions = {}) {
    const patterns = (exclusions.excludeUrlPatterns ?? [])
      .map((pattern) => observationPattern(pattern, "substring", false));
    const included = (request?: Request) => !!request
      && !exclusions.excludeResourceTypes?.includes(request.type ?? "")
      && !patterns.some((matches) => matches(request.url));
    let changedAt = Date.now();
    const listener = (before?: Request, after?: Request) => {
      if (included(before) || included(after)) changedAt = Date.now();
    };
    this.listeners.add(listener);
    return {
      snapshot: () => this.measure(included, changedAt),
      pendingRequests: () => this.pendingRequests(included),
      dispose: () => { this.listeners.delete(listener); },
    };
  }

  public snapshot() {
    return this.measure(() => true, this.changedAt);
  }

  private pendingRequests(included: (request: Request) => boolean) {
    this.assertWithinLimit();
    const requests = [...this.inflight.values()].filter(included)
      .sort((left, right) => left.startedAt - right.startedAt);
    const now = Date.now();
    return {
      pendingRequests: requests.slice(0, PENDING_LIMIT).map((request) => ({
        url: request.url.slice(0, PENDING_URL_LIMIT),
        urlTruncated: request.url.length > PENDING_URL_LIMIT,
        type: (request.type ?? "unknown").slice(0, PENDING_TYPE_LIMIT),
        typeTruncated: (request.type?.length ?? 0) > PENDING_TYPE_LIMIT,
        startedAt: request.startedAt,
        elapsedMs: Math.max(0, now - request.startedAt),
      })),
      pendingRequestsOmitted: Math.max(0, requests.length - PENDING_LIMIT),
    };
  }

  private assertWithinLimit(): void {
    if (this.overflow) {
      throw new ToolError("TOOL_ERROR", "Network idle tracking exceeded its limit.");
    }
  }

  private measure(included: (request: Request) => boolean, changedAt: number) {
    this.assertWithinLimit();
    const inflight = [...this.inflight.values()].filter(included).length;
    return { inflight, idleForMs: inflight ? 0
      : Date.now() - Math.max(changedAt, this.navigatedAt) };
  }
}
