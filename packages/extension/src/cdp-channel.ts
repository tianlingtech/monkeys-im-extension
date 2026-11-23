import { z } from "zod";

import type {
  CdpCommandFrame,
  CdpEventFrame,
  CdpResultFrame,
} from "@mie/tool-defs/native-protocol";

import { debuggerManager } from "./debugger.js";
import { ToolError } from "./errors.js";
import { withRelayActivity } from "./relay-activity.js";
import { RelayStateSync } from "./relay-state-sync.js";
import { isRelayCookieMethod, relayCookies } from "./relay-cookies.js";
import {
  beginRelayOwner, currentRelayOwner, endRelayOwner,
} from "./tools/relay-owner.js";
import { childSessions } from "./observation/child-sessions.js";
import {
  createManagedTab,
  closeWithAudit,
  onManagedTabCreated,
  onManagedTabRemoved,
} from "./tools/tabs.js";

const DebuggeeSchema = z.object({
  tabId: z.number().int().positive(),
});
const DebuggerSessionSchema = DebuggeeSchema.extend({
  sessionId: z.string().min(1).optional(),
});
const AttachParamsSchema = z.object({ target: DebuggeeSchema }).strict();
const DetachParamsSchema = AttachParamsSchema;
const SendCommandParamsSchema = z
  .object({
    target: DebuggerSessionSchema.extend({ browser: z.literal(true).optional() }),
    method: z.string().min(1),
    params: z.record(z.string(), z.unknown()).default({}),
  })
  .strict();
const CreateParamsSchema = z
  .object({
    createProperties: z
      .object({
        active: z.boolean().optional(),
        index: z.number().int().nonnegative().optional(),
        openerTabId: z.number().int().positive().optional(),
        pinned: z.boolean().optional(),
        url: z.string().optional(),
        windowId: z.number().int().optional(),
      })
      .strict(),
  })
  .strict();
const RemoveParamsSchema = z
  .object({
    tabIds: z.union([
      z.number().int().positive(),
      z.array(z.number().int().positive()).min(1),
    ]),
  })
  .strict();

type ChannelFrame = CdpResultFrame | CdpEventFrame;

export class CdpChannel {
  private relayConnected = false;
  private readonly stateSync = new RelayStateSync((event) => {
    const { source, method, params, replayed } = event;
    this.sendEvent("chrome.debugger.onEvent", {
      source, method, params, ...(replayed ? { replayed } : {}),
    });
  });

  public constructor(private readonly sendFrame: (frame: ChannelFrame) => void) {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (this.relayConnected && source.tabId !== undefined) {
        this.stateSync.forward(source, method, params ?? {});
      }
    });
    chrome.debugger.onDetach.addListener((source, reason) => {
      if (source.tabId === undefined) return;
      const parsed = DebuggerSessionSchema.safeParse(source);
      if (parsed.success && parsed.data.sessionId) {
        this.stateSync.detached(parsed.data);
        return;
      }
      this.sendEvent("chrome.debugger.onDetach", { source, reason });
    });
    onManagedTabCreated((tab) => {
      this.sendEvent("chrome.tabs.onCreated", { tab });
    });
    onManagedTabRemoved((tabId, removeInfo) => {
      this.sendEvent("chrome.tabs.onRemoved", { tabId, removeInfo });
    });
  }

  public setRelayConnected(connected: boolean): void {
    if (connected !== this.relayConnected) {
      this.stateSync.reset();
      childSessions.relayChanged(connected);
      if (connected) beginRelayOwner();
      else endRelayOwner();
    }
    this.relayConnected = connected;
  }

  public reset(): void {
    this.setRelayConnected(false);
  }

  public async handleCommand(
    frame: CdpCommandFrame,
    sendResponse = this.sendFrame,
    isCurrent = () => true,
  ): Promise<void> {
    let replied: (() => () => void) | undefined;
    let result: CdpResultFrame;
    try {
      const payload = await this.execute(frame, (callback) => { replied = callback; });
      result = { id: frame.id, type: "cdp_result", payload };
    } catch (error) {
      const message = chromeErrorMessage(error);
      result = { id: frame.id, type: "cdp_result", error: { message } };
    }
    let replay: (() => void) | undefined;
    if (!isCurrent()) return;
    try { replay = replied?.(); } catch (error) {
      const message = ["error" in result ? result.error.message : undefined,
        chromeErrorMessage(error)]
        .filter(Boolean).join("; ");
      result = { id: frame.id, type: "cdp_result", error: { message } };
    }
    sendResponse(result);
    replay?.();
  }

  private async execute(
    frame: CdpCommandFrame, onReply: (callback: () => () => void) => void,
  ): Promise<Record<string, unknown>> {
    switch (frame.command) {
      case "chrome.debugger.attach":
        return await this.attach(frame.params);
      case "chrome.debugger.detach":
        return await this.detach(frame.params);
      case "chrome.debugger.sendCommand":
        return await this.command(frame.params, onReply);
      case "chrome.tabs.create":
        return await this.createTab(frame.params);
      case "chrome.tabs.remove":
        return await this.removeTabs(frame.params);
    }
  }

  private async attach(
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const { target } = AttachParamsSchema.parse(params);
    await debuggerManager.ensureAttached(target.tabId);
    return {};
  }

  private async detach(
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const { target } = DetachParamsSchema.parse(params);
    await debuggerManager.detach(target.tabId);
    this.sendEvent("chrome.debugger.onDetach", {
      source: target, reason: "detached_by_command",
    });
    return {};
  }

  private async command(
    params: Record<string, unknown>,
    onReply: (callback: () => () => void) => void,
  ): Promise<Record<string, unknown>> {
    const { target: { browser, ...target }, method, params: commandParams } =
      SendCommandParamsSchema.parse(params);
    if (isRelayCookieMethod(method)) {
      return z.record(z.string(), z.unknown()).parse(
        await relayCookies(target, method, commandParams) ?? {});
    }
    onReply(this.stateSync.responseBoundary(target, method));
    const run = () => childSessions.relayCommand(target, method, commandParams,
      () => this.stateSync.command(target, method, commandParams));
    const result = browser
      ? await run()
      : await withRelayActivity(target, method, run);
    return z.record(z.string(), z.unknown()).parse(result ?? {});
  }

  private async createTab(
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const { createProperties } = CreateParamsSchema.parse(params);
    const tab = await createManagedTab(createProperties, currentRelayOwner() ?? undefined);
    return z.record(z.string(), z.unknown()).parse(tab);
  }

  private async removeTabs(
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const { tabIds } = RemoveParamsSchema.parse(params);
    await closeWithAudit(Array.isArray(tabIds) ? [...new Set(tabIds)] : [tabIds]);
    return {};
  }

  private sendEvent(
    event: CdpEventFrame["event"],
    params: Record<string, unknown>,
  ): void {
    this.sendFrame({ type: "cdp_event", event, params });
  }
}

function chromeErrorMessage(error: unknown): string {
  if (error instanceof ToolError && error.cause instanceof Error) {
    return error.cause.message;
  }
  return error instanceof Error ? error.message : String(error);
}
