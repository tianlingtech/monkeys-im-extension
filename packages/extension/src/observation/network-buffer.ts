import { z } from "zod";

import { ObservationBuffer, OBSERVATION_CAPACITY } from "./buffer.js";
import type { ChildSource } from "./child-source.js";
import {
  parseNetworkUpdate, parseRequest, type NetworkEntry,
} from "./events.js";
import {
  parseHeaders, requestContentType, requestMultipartContentType, type NetworkHeaders,
} from "./network-headers.js";

const IdSchema = z.object({ requestId: z.string().min(1).max(1024) });
const ExtraSchema = IdSchema.extend({ headers: z.record(z.string(), z.string()) });
const ResponseExtraSchema = ExtraSchema.extend({ statusCode: z.number().int() });
const REQUEST_EXTRA = "Network.requestWillBeSentExtraInfo";
const RESPONSE_EXTRA = "Network.responseReceivedExtraInfo";
interface Hop {
  id: string;
  expected?: boolean;
  requestDone: boolean;
  responseDone: boolean;
  terminal: boolean;
}
interface RequestExtra {
  headers: NetworkHeaders;
  metadata?: Pick<NonNullable<NetworkEntry["capture"]>,
    "contentType" | "multipartContentType">;
}
interface Chain {
  source?: ChildSource;
  hops: readonly Hop[];
  requests: readonly RequestExtra[];
  responses: readonly NetworkHeaders[];
  blocked: boolean;
}

export class NetworkBuffer extends ObservationBuffer<NetworkEntry> {
  private readonly chains = new Map<string, Chain>();
  private readonly retired = new Set<string>();
  private disabled = false;
  private acceptEarlyExtras = true;

  public collect(method: string, params: unknown, source?: ChildSource) {
    try {
      return this.collectValid(method, params, source);
    } catch (error) {
      if (error instanceof z.ZodError) this.invalidate(params, source);
      throw error;
    }
  }

  public override read(
    ...args: Parameters<ObservationBuffer<NetworkEntry>["read"]>
  ): { content: string } {
    if (args[2]) {
      for (const entry of this.entries) {
        this.retired.add(requestKey(entry.requestId, entry.source));
      }
    }
    const result = super.read(...args);
    if (args[2]) {
      for (const key of this.chains.keys()) this.retired.add(key);
      this.chains.clear();
      this.acceptEarlyExtras = false;
      if (this.retired.size > OBSERVATION_CAPACITY) this.disable();
    }
    return result;
  }

  private collectValid(method: string, params: unknown, source?: ChildSource) {
    if (method === REQUEST_EXTRA || method === RESPONSE_EXTRA) {
      this.extra(method, params, source);
      return [];
    }
    if (method === "Network.requestWillBeSent") {
      return this.request(params, source);
    }
    const { requestId, fields, hasExtraInfo } = parseNetworkUpdate(method, params);
    const previous = this.latest(requestId, source);
    const key = requestKey(requestId, source);
    const terminal = method !== "Network.responseReceived";
    if (previous) {
      const responseHeaders = previous.responseHeaders?.source === "extra-info"
        ? previous.responseHeaders : fields.responseHeaders;
      this.updateLast((item) => item === previous, {
        ...fields, ...(responseHeaders ? { responseHeaders } : {}),
      });
    }
    this.changeLastHop(key, { ...(hasExtraInfo === undefined ? {} : {
      expected: hasExtraInfo,
    }), ...(terminal ? { terminal: true } : {}) });
    this.flush(key);
    const current = this.latest(requestId, source);
    return current ? [current] : [];
  }

  private request(params: unknown, source?: ChildSource): readonly NetworkEntry[] {
    const { entry, redirect, redirectHasExtraInfo } = parseRequest(params);
    const key = requestKey(entry.requestId, source);
    const previous = this.latest(entry.requestId, source);
    const snapshots: NetworkEntry[] = [];
    if (redirect && previous) {
      const responseHeaders = previous.responseHeaders?.source === "extra-info"
        ? previous.responseHeaders : redirect.responseHeaders;
      snapshots.push(this.updateLast((item) => item === previous, {
        ...redirect, responseHeaders,
      })!);
    }
    if (redirect) this.changeLastHop(key, { expected: redirectHasExtraInfo });
    const current = { ...entry, ...(source ? { source } : {}) };
    this.append(current);
    const existing = this.chains.get(key);
    const chain = existing?.source === source ? existing : undefined;
    const blocked = this.disabled || this.retired.has(key) ||
      chain?.blocked === true || Boolean(redirect && !chain?.hops.length) ||
      Boolean(!redirect && (previous || chain?.hops.length));
    this.store(key, {
      source, blocked, hops: [...(redirect ? chain?.hops ?? [] : []), {
        id: current.capture!.id, requestDone: false, responseDone: false,
        terminal: false,
      }], requests: blocked ? [] : chain?.requests ?? [],
      responses: blocked ? [] : chain?.responses ?? [],
    });
    this.flush(key);
    return [...snapshots, this.latest(entry.requestId, source) ?? current];
  }

  private extra(method: string, params: unknown, source?: ChildSource): void {
    const response = method === RESPONSE_EXTRA;
    const event = response ? ResponseExtraSchema.parse(params)
      : ExtraSchema.parse(params);
    const key = requestKey(event.requestId, source);
    if (this.disabled || this.retired.has(key)) return;
    const existing = this.chains.get(key);
    if (!existing && !this.acceptEarlyExtras) return;
    if (existing && (existing.source !== source || existing.blocked)) return;
    const chain = existing ?? {
      source, hops: [], requests: [], responses: [], blocked: false,
    };
    const headers = parseHeaders(event.headers, {
      source: "extra-info", extraInfo: "available",
      ...("statusCode" in event ? { statusCode: event.statusCode as number } : {}),
    });
    this.store(key, { ...chain,
      requests: response ? chain.requests : [...chain.requests, {
        headers, metadata: requestMetadata(event.headers),
      }],
      responses: response ? [...chain.responses, headers] : chain.responses,
    });
    this.flush(key);
  }

  private flush(key: string): void {
    const chain = this.chains.get(key);
    if (!chain) return;
    if (chain.blocked || this.disabled) {
      for (const hop of chain.hops) this.headerState(hop.id, "unavailable");
      return;
    }
    const requests = [...chain.requests];
    const responses = [...chain.responses];
    let requestBlocked = false;
    let responseBlocked = false;
    const hops = chain.hops.map((value) => {
      const hop = { ...value };
      if (hop.expected === undefined && hop.terminal &&
        !requestBlocked && !responseBlocked && requests.length && responses.length) {
        hop.expected = true;
      }
      if (hop.expected === undefined) {
        if (hop.terminal) this.headerState(hop.id, "unavailable");
        requestBlocked = true;
        responseBlocked = true;
      } else if (hop.expected === false) {
        this.headerState(hop.id, "unavailable");
      } else {
        const request = !requestBlocked && !hop.requestDone ? requests.shift()
          : undefined;
        const response = !responseBlocked && !hop.responseDone ? responses.shift()
          : undefined;
        this.applyExtra(hop.id, request, response);
        hop.requestDone ||= Boolean(request);
        hop.responseDone ||= Boolean(response);
        requestBlocked ||= !hop.requestDone;
        responseBlocked ||= !hop.responseDone;
      }
      return hop;
    });
    if (hops.at(-1)?.terminal && hops.every((hop) => hop.expected === false ||
      (hop.requestDone && hop.responseDone))) {
      this.chains.delete(key);
    } else this.store(key, { ...chain, hops, requests, responses });
  }

  private applyExtra(
    id: string, request?: RequestExtra, response?: NetworkHeaders,
  ): void {
    if (!request && !response) return;
    const entry = this.entries.find((item) => item.capture?.id === id);
    if (!entry) return;
    this.updateLast((item) => item === entry, {
      ...(request ? { requestHeaders: request.headers } : {}),
      ...(request?.metadata && entry.capture
        ? { capture: { ...entry.capture, ...request.metadata } } : {}),
      ...(response ? { responseHeaders: response } : {}),
    });
  }

  private headerState(id: string, state: "unavailable"): void {
    const entry = this.entries.find((item) => item.capture?.id === id);
    if (!entry) return;
    const headers = (value?: NetworkHeaders) => value?.source === "extra-info"
      ? value : { ...(value ?? parseHeaders(undefined)), source: "base" as const,
        extraInfo: state };
    this.updateLast((item) => item === entry, {
      requestHeaders: headers(entry.requestHeaders),
      responseHeaders: headers(entry.responseHeaders),
    });
  }

  private changeLastHop(key: string, fields: Partial<Hop>): void {
    const chain = this.chains.get(key);
    if (!chain) return;
    this.chains.set(key, { ...chain, hops: chain.hops.map((hop, index) =>
      index === chain.hops.length - 1 ? { ...hop, ...fields } : hop) });
  }

  private latest(requestId: string, source?: ChildSource): NetworkEntry | undefined {
    return this.entries.filter((entry) => entry.requestId === requestId &&
      entry.source === source).at(-1);
  }

  private store(key: string, chain: Chain): void {
    if (this.disabled) {
      for (const hop of chain.hops) this.headerState(hop.id, "unavailable");
      return;
    }
    this.chains.set(key, chain);
    const states = [...this.chains.values()];
    if (states.length > OBSERVATION_CAPACITY ||
      states.reduce((sum, item) => sum + item.hops.length, 0) > OBSERVATION_CAPACITY ||
      states.reduce((sum, item) => sum + item.requests.length + item.responses.length,
        0) > OBSERVATION_CAPACITY) this.disable();
  }

  private invalidate(params: unknown, source?: ChildSource): void {
    const id = IdSchema.safeParse(params);
    if (!id.success) return;
    const key = requestKey(id.data.requestId, source);
    const chain = this.chains.get(key);
    if (chain) {
      this.chains.set(key, { ...chain, blocked: true, requests: [], responses: [] });
      this.flush(key);
    }
    this.retired.add(key);
    if (this.retired.size > OBSERVATION_CAPACITY) this.disable();
  }

  private disable(): void {
    this.disabled = true;
    for (const entry of this.entries) {
      if (entry.capture) this.headerState(entry.capture.id, "unavailable");
    }
    this.chains.clear();
    this.retired.clear();
  }
}

function requestKey(requestId: string, source?: ChildSource): string {
  return JSON.stringify([source?.sessionId ?? null, requestId]);
}

function requestMetadata(headers: Record<string, string>): RequestExtra["metadata"] {
  if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
    return undefined;
  }
  return { contentType: requestContentType(headers),
    multipartContentType: requestMultipartContentType(headers) };
}
