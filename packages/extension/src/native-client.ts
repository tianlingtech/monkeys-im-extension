import {
  TOOL_DEFINITION_MAP,
  PreparedFileInputInputSchema,
  PreparedPasswordInputSchema,
  PASSWORD_ERROR_MESSAGES,
  isToolName,
} from "@mie/tool-defs/schemas";
import {
  NativeOutgoingFrameSchema,
  type NativeIncomingFrame,
  type ToolRequestFrame,
  type ErrorCode,
} from "@mie/tool-defs/native-protocol";
import type { ScreenshotDiagnosticMetadata } from "@mie/tool-defs/schemas";

import { CdpChannel } from "./cdp-channel.js";
import { toToolError } from "./errors.js";
import { restoreManagedTabs, isManagedTab } from "./tools/tabs.js";
import { TOOL_HANDLERS } from "./tools/index.js";
import { withToolActivity } from "./tools/tab-activity.js";
import { ProfileSettings } from "./profile-settings.js";

const HOST_NAME = "im.mie.bridge";
const HEARTBEAT_INTERVAL_MS = 15_000;
const RECONNECT_INITIAL_DELAY_MS = 250;
const RECONNECT_MAX_DELAY_MS = 30_000;
const RECONNECT_STABLE_MS = 1_000;
const KEEPALIVE_ALARM = "mie-keepalive";

export class NativeBridgeClient {
  private readonly settings = new ProfileSettings(() => this.reconnectProfile());
  private port: chrome.runtime.Port | undefined;
  private nameTaken = false;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectResetTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectDelayMs = RECONNECT_INITIAL_DELAY_MS;
  private readonly cdpChannel = new CdpChannel((frame) => {
    this.sendNativeFrame(frame);
  });

  public async start(): Promise<void> {
    await this.settings.load();
    chrome.alarms.onAlarm.addListener(this.onAlarm);
    await chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
    this.connect();
    await restoreManagedTabs();
  }

  private readonly onAlarm = (alarm: chrome.alarms.Alarm): void => {
    if (alarm.name !== KEEPALIVE_ALARM) {
      return;
    }
    if (this.port) {
      this.sendHeartbeat();
      return;
    }
    this.connect();
  };

  private connect(): void {
    if (this.port || this.reconnectTimer) {
      return;
    }
    try {
      this.cdpChannel.reset();
      const port = chrome.runtime.connectNative(HOST_NAME);
      this.nameTaken = false;
      this.port = port;
      port.onMessage.addListener((message: unknown) => {
        if (this.port === port) void this.onMessage(message, port);
      });
      port.onDisconnect.addListener(() => this.onDisconnect(port));
      port.postMessage({
        type: "profile_register", profile: this.settings.registrationProfile,
      });
      this.startHeartbeat();
      this.scheduleReconnectReset(port);
    } catch (error) {
      console.error("Native host connection failed.", error);
      this.scheduleReconnect();
    }
  }

  private onDisconnect(port: chrome.runtime.Port): void {
    if (this.port !== port) {
      return;
    }
    const message = chrome.runtime.lastError?.message;
    if (message) {
      console.error("Native host disconnected.", message);
    }
    this.settings.status = "disconnected";
    this.port = undefined;
    this.cdpChannel.reset();
    this.stopHeartbeat();
    this.stopReconnectReset();
    this.scheduleReconnect();
  }

  private reconnectProfile(): void {
    const oldPort = this.port;
    this.port = undefined;
    this.stopHeartbeat();
    this.stopReconnectReset();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.cdpChannel.reset();
    oldPort?.disconnect();
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) {
      return;
    }
    const delayMs = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(
      this.reconnectDelayMs * 2,
      RECONNECT_MAX_DELAY_MS,
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delayMs);
  }

  private scheduleReconnectReset(port: chrome.runtime.Port): void {
    this.stopReconnectReset();
    this.reconnectResetTimer = setTimeout(() => {
      this.reconnectResetTimer = undefined;
      if (this.port === port) {
        this.reconnectDelayMs = RECONNECT_INITIAL_DELAY_MS;
      }
    }, RECONNECT_STABLE_MS);
  }

  private stopReconnectReset(): void {
    if (this.reconnectResetTimer) {
      clearTimeout(this.reconnectResetTimer);
      this.reconnectResetTimer = undefined;
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.sendHeartbeat();
    this.heartbeatTimer = setInterval(
      () => this.sendHeartbeat(),
      HEARTBEAT_INTERVAL_MS,
    );
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
  }

  private sendHeartbeat(): void {
    try {
      this.port?.postMessage({ type: "heartbeat", timestamp: Date.now() });
    } catch (error) {
      console.error("Heartbeat send failed.", error);
    }
  }

  private async onMessage(raw: unknown, port: chrome.runtime.Port): Promise<void> {
    const id = extractId(raw);
    const result = NativeOutgoingFrameSchema.safeParse(raw);
    if (!result.success) {
      if (id) {
        if (isCdpCommand(raw)) {
          this.sendNativeFrame({
            id,
            type: "cdp_result",
            error: { message: "Invalid CDP command frame." },
          });
        } else {
          this.replyError(id, "TOOL_ERROR", "Invalid tool request frame.");
        }
      }
      return;
    }
    const frame = result.data;
    if (frame.type === "profile_name_taken") {
      this.nameTaken = true;
      return;
    }
    if (frame.type === "profile_status") {
      try {
        await this.settings.updateRegistration(
          frame, () => this.port === port, this.nameTaken,
        );
      } catch (error) {
        console.error("Unable to persist registered profile name.", error);
        if (this.port === port) {
          this.settings.status = "NOT_SENT";
          this.reconnectProfile();
        }
      }
      return;
    }
    if (frame.type === "relay_state") {
      this.cdpChannel.setRelayConnected(frame.connected);
      return;
    }
    if (frame.type === "cdp_command") {
      await this.cdpChannel.handleCommand(frame,
        (response) => this.sendNativeFrame(response, port), () => this.port === port);
      return;
    }
    await this.handleToolRequest(frame, port);
  }

  private async handleToolRequest(
    request: ToolRequestFrame, port: chrome.runtime.Port,
  ): Promise<void> {
    if (!isToolName(request.tool)) {
      this.replyError(request.id, "TOOL_ERROR", "Unknown tool name.");
      return;
    }
    const definition = TOOL_DEFINITION_MAP.get(request.tool);
    const handler = TOOL_HANDLERS.get(request.tool);
    if (!definition || !handler) {
      this.replyError(request.id, "TOOL_ERROR", "Tool handler is unavailable.");
      return;
    }
    const inputSchema = request.tool === "set_input_files"
      ? PreparedFileInputInputSchema : request.tool === "set_password_from_file"
        ? PreparedPasswordInputSchema : definition.inputSchema;
    const argsResult = inputSchema.safeParse(request.args);
    if (!argsResult.success) {
      if (request.tool === "set_password_from_file") {
        this.replyError(request.id, "SECRET_INPUT_FAILED",
          PASSWORD_ERROR_MESSAGES.SECRET_INPUT_FAILED);
      } else this.replyError(request.id, "TOOL_ERROR", argsResult.error.message);
      return;
    }
    try {
      const payload = await withToolActivity(request.tool, argsResult.data,
        request.timeout_ms, () => handler(argsResult.data, {
          timeoutMs: request.timeout_ms,
        }), isManagedTab);
      this.sendNativeFrame({
        id: request.id,
        type: "tool_response",
        payload,
      }, port);
    } catch (error) {
      const toolError = toToolError(error);
      this.replyError(request.id, toolError.code, toolError.message, port,
        toolError.data);
    }
  }

  private replyError(
    id: string,
    code: ErrorCode,
    message: string,
    port = this.port,
    data?: ScreenshotDiagnosticMetadata,
  ): void {
    this.sendNativeFrame({
      id,
      type: "tool_response",
      error: { code, message, ...(data ? { data } : {}) },
    }, port);
  }

  private sendNativeFrame(frame: NativeIncomingFrame, port = this.port): void {
    if (port !== this.port) return;
    try {
      if (!this.port) {
        throw new Error("Native host disconnected before response send.");
      }
      this.port.postMessage(frame);
    } catch (error) {
      console.error("Native response send failed.", error);
    }
  }
}

function isCdpCommand(raw: unknown): boolean {
  return (
    typeof raw === "object" &&
    raw !== null &&
    "type" in raw &&
    raw.type === "cdp_command"
  );
}

function extractId(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null || !("id" in raw)) {
    return undefined;
  }
  return typeof raw.id === "string" && raw.id.length > 0 ? raw.id : undefined;
}
