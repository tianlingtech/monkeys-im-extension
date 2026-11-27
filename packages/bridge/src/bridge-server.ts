import { EventEmitter } from "node:events";
import net from "node:net";
import { sameProfile, type ProfileIdentity } from "@mie/tool-defs/profiles";

import {
  NativeIncomingFrameSchema,
  type CdpCommandFrame,
  type CdpEventFrame,
  type CdpResultFrame,
  type ToolResponseFrame,
} from "@mie/tool-defs/native-protocol";
import {
  SOCKET_DEFAULT_TIMEOUT_MS,
  SocketToolRequestFrameSchema,
  createSocketHelloFrame,
} from "@mie/tool-defs/socket-protocol";
import {
  TOOL_DEFINITION_MAP,
  PASSWORD_ERROR_MESSAGES,
  isToolName,
  type ToolName,
} from "@mie/tool-defs/schemas";
import type { ErrorCode } from "@mie/tool-defs/protocol";

import { writeFrameToSocket } from "./client-io.js";
import { InputFilesError, prepareInputFiles } from "./input-files.js";
import {
  PasswordSourceError, passwordGrantsPath, preparePasswordInput,
} from "./password-source.js";
import { passwordResponse } from "./password-response.js";
import type { NativeTransport } from "./native-messaging.js";
import {
  ensureSecureSocketDirectory,
  removeOwnedSocket,
  removeStaleSocket,
  secureSocket,
  withSocketLock,
  withSocketLockRetry,
} from "./socket.js";

export const MAX_CLIENT_FRAME_BYTES = 1024 * 1024;
export const BRIDGE_VERSION = "0.1.2";

interface ClientState {
  readonly clientId: number;
  readonly socket: net.Socket;
  buffer: string;
  discardingOversizedLine: boolean;
}

interface PendingRequest {
  readonly passwordTarget?: number;
  readonly client: ClientState;
  readonly originalId: string;
  readonly timer: NodeJS.Timeout;
}

interface PendingRelayRequest {
  readonly passwordTarget?: number;
  readonly reject: (error: Error) => void;
  readonly resolve: (payload: Record<string, unknown>) => void;
  readonly timer: NodeJS.Timeout;
}

export class BridgeProtocolServer extends EventEmitter {
  private readonly server: net.Server;
  private readonly clients = new Map<number, ClientState>();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly pendingRelay = new Map<string, PendingRelayRequest>();
  private nextClientId = 0;
  private nextRequestId = 0;
  private nextRelayRequestId = 0;
  private ownsSocket = false;
  private nativeGeneration = 0;

  public constructor(
    private readonly transport: NativeTransport,
    private readonly socketPath: string,
    private readonly grantPath = passwordGrantsPath(),
    private readonly profile?: ProfileIdentity,
  ) {
    super();
    this.server = net.createServer((socket) => this.accept(socket));
    this.server.on("error", (error) => this.emit("error", error));
    this.transport.on("message", (message) => this.routeNativeMessage(message));
    this.transport.on("disconnect", () => {
      this.nativeGeneration += 1;
      this.rejectInFlight();
    });
  }

  public async start(): Promise<void> {
    await ensureSecureSocketDirectory(this.socketPath);
    await withSocketLock(this.socketPath, async () => {
      await removeStaleSocket(this.socketPath);
      await this.listen();
      this.ownsSocket = true;
      try {
        await secureSocket(this.socketPath);
      } catch (error) {
        await this.closeServer();
        await removeOwnedSocket(this.socketPath);
        this.ownsSocket = false;
        throw error;
      }
    });
  }

  public async stop(): Promise<void> {
    this.nativeGeneration += 1;
    for (const client of this.clients.values()) {
      client.socket.destroy();
    }
    this.clients.clear();
    this.clearPending();
    if (this.ownsSocket) {
      await withSocketLockRetry(this.socketPath, async () => {
        await this.closeServer();
        await removeOwnedSocket(this.socketPath);
        this.ownsSocket = false;
      });
      return;
    }
    await this.closeServer();
  }

  public async sendCdpCommand(
    command: CdpCommandFrame["command"],
    params: Record<string, unknown>,
    timeoutMs = SOCKET_DEFAULT_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const id = `relay-cdp:${++this.nextRelayRequestId}`;
    return await this.sendRelayRequest(
      { id, type: "cdp_command", command, params },
      timeoutMs,
    );
  }

  public async requestTool(
    tool: ToolName,
    args: Record<string, unknown>,
    timeoutMs = SOCKET_DEFAULT_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const definition = TOOL_DEFINITION_MAP.get(tool);
    if (!definition) {
      throw new Error(`Unknown tool: ${tool}`);
    }
    const validated = definition.inputSchema.safeParse(args);
    if (!validated.success) {
      if (tool === "set_password_from_file") throw new PasswordSourceError();
      throw validated.error;
    }
    let parsedArgs: Record<string, unknown> = validated.data;
    const deadline = Date.now() + timeoutMs;
    if (tool === "set_input_files") {
      parsedArgs = await this.prepareFiles(parsedArgs, timeoutMs);
      timeoutMs = this.remainingFileTime(deadline);
    }
    if (tool === "set_password_from_file") {
      parsedArgs = await this.preparePassword(parsedArgs, timeoutMs);
      timeoutMs = this.remainingFileTime(deadline);
    }
    const id = `relay-tool:${++this.nextRelayRequestId}`;
    return await this.sendRelayRequest(
      {
        id,
        type: "tool_request",
        tool,
        args: parsedArgs,
        timeout_ms: timeoutMs,
      },
      timeoutMs,
      tool === "set_password_from_file" ? Number(parsedArgs.backendNodeId) : undefined,
    );
  }

  public sendRelayState(connected: boolean): boolean {
    if (!this.transport.available) {
      return false;
    }
    try {
      this.transport.send({ type: "relay_state", connected });
      return true;
    } catch (error) {
      this.emit("nativeError", error);
      return false;
    }
  }

  public onCdpEvent(listener: (event: CdpEventFrame) => void): () => void {
    this.on("cdpEvent", listener);
    return () => this.off("cdpEvent", listener);
  }

  public onNativeDisconnect(listener: () => void): () => void {
    this.on("nativeDisconnect", listener);
    return () => this.off("nativeDisconnect", listener);
  }

  public onNativeHeartbeat(listener: () => void): () => void {
    this.on("nativeHeartbeat", listener);
    return () => this.off("nativeHeartbeat", listener);
  }

  private accept(socket: net.Socket): void {
    const client: ClientState = {
      clientId: ++this.nextClientId,
      socket,
      buffer: "",
      discardingOversizedLine: false,
    };
    this.clients.set(client.clientId, client);
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onClientData(client, chunk));
    socket.on("close", () => this.removeClient(client));
    socket.on("error", (error) => {
      this.emit("clientError", error);
      socket.destroy();
    });
    this.writeFrame(client, createSocketHelloFrame(BRIDGE_VERSION, this.profile));
  }

  private onClientData(client: ClientState, chunk: string): void {
    const remaining = this.skipDiscardedLine(client, chunk);
    if (remaining === undefined || client.socket.destroyed) {
      return;
    }
    client.buffer += remaining;
    this.pumpClientLines(client);
    if (
      !client.socket.destroyed &&
      Buffer.byteLength(client.buffer, "utf8") > MAX_CLIENT_FRAME_BYTES
    ) {
      const id = bestEffortExtractId(client.buffer);
      if (!id) {
        client.socket.destroy();
        return;
      }
      this.writeError(
        client,
        id,
        "TOOL_ERROR",
        "Client frame exceeds the 1 MiB limit.",
      );
      client.buffer = "";
      client.discardingOversizedLine = true;
    }
  }

  private pumpClientLines(client: ClientState): void {
    let lineEnd = client.buffer.indexOf("\n");
    while (lineEnd >= 0) {
      const rawLine = client.buffer.slice(0, lineEnd);
      const line = rawLine.trim();
      client.buffer = client.buffer.slice(lineEnd + 1);
      if (line) {
        if (Buffer.byteLength(rawLine, "utf8") > MAX_CLIENT_FRAME_BYTES) {
          const id = bestEffortExtractId(rawLine);
          if (!id) {
            client.socket.destroy();
            return;
          }
          this.writeError(
            client,
            id,
            "TOOL_ERROR",
            "Client frame exceeds the 1 MiB limit.",
          );
        } else {
          this.handleClientLine(client, line);
        }
      }
      if (client.socket.destroyed) {
        return;
      }
      lineEnd = client.buffer.indexOf("\n");
    }
  }

  private skipDiscardedLine(
    client: ClientState,
    chunk: string,
  ): string | undefined {
    if (!client.discardingOversizedLine) {
      return chunk;
    }
    const lineEnd = chunk.indexOf("\n");
    if (lineEnd < 0) {
      return undefined;
    }
    client.discardingOversizedLine = false;
    return chunk.slice(lineEnd + 1);
  }

  private handleClientLine(client: ClientState, line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch (error) {
      this.emit("clientError", error);
      return;
    }
    const id = this.extractId(raw);
    const requestResult = SocketToolRequestFrameSchema.safeParse(raw);
    if (!requestResult.success) {
      if (id) {
        this.writeError(client, id, "TOOL_ERROR", "Invalid tool request frame.");
      }
      return;
    }
    const request = requestResult.data;
    if ((request.expectedProfile && (!this.profile
      || !sameProfile(request.expectedProfile, this.profile)))
      || (request.args.profile ?? "default") !== (this.profile?.name ?? "default")) {
      this.writeError(client, request.id, "PROFILE_IDENTITY_MISMATCH",
        "The requested profile does not match this bridge instance.");
      return;
    }
    if (!isToolName(request.tool)) {
      this.writeError(client, request.id, "TOOL_ERROR", "Unknown tool name.");
      return;
    }
    const definition = TOOL_DEFINITION_MAP.get(request.tool);
    if (!definition) {
      this.writeError(client, request.id, "TOOL_ERROR", "Unknown tool name.");
      return;
    }
    const argsResult = definition.inputSchema.safeParse(request.args);
    if (!argsResult.success) {
      this.writeError(client, request.id,
        request.tool === "set_password_from_file" ? "INVALID_SECRET_SOURCE" : "TOOL_ERROR",
        request.tool === "set_password_from_file"
          ? PASSWORD_ERROR_MESSAGES.INVALID_SECRET_SOURCE : argsResult.error.message);
      return;
    }
    const { profile: _profile, ...args } = argsResult.data as Record<string, unknown>;
    const validated = { ...request, args };
    if (request.tool === "set_input_files") {
      void this.forwardFiles(client, validated);
    } else if (request.tool === "set_password_from_file") {
      void this.forwardPassword(client, validated);
    } else this.forwardRequest(client, validated);
  }

  private async preparePassword(args: unknown, timeoutMs: number) {
    const generation = this.nativeGeneration;
    if (!this.transport.available) {
      throw new InputFilesError("NOT_SENT", "Password request was not sent.");
    }
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new InputFilesError("TIMEOUT", "Password preparation timed out."));
      }, timeoutMs);
    });
    try {
      const prepared = await Promise.race([
        preparePasswordInput({ ...(args as Record<string, unknown>),
          profile: this.profile?.name ?? "default" }, this.grantPath, controller.signal),
        timeout,
      ]);
      if (generation !== this.nativeGeneration || !this.transport.available) {
        throw new InputFilesError("NOT_SENT", "Password request was not sent.");
      }
      return prepared;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }

  private async forwardPassword(
    client: ClientState, request: ReturnType<typeof SocketToolRequestFrameSchema.parse>,
  ): Promise<void> {
    const budget = request.timeout_ms ?? SOCKET_DEFAULT_TIMEOUT_MS;
    const deadline = Date.now() + budget;
    try {
      const args = await this.preparePassword(request.args, budget);
      if (client.socket.destroyed || !this.clients.has(client.clientId)) return;
      this.forwardRequest(client, { ...request, args,
        timeout_ms: this.remainingFileTime(deadline) });
    } catch (error) {
      const code = error instanceof InputFilesError ? error.code : "INVALID_SECRET_SOURCE";
      const message = code === "NOT_SENT" ? "Password request was not sent."
        : code === "TIMEOUT" ? "Password preparation timed out."
          : PASSWORD_ERROR_MESSAGES.INVALID_SECRET_SOURCE;
      this.writeError(client, request.id, code, message);
    }
  }

  private async prepareFiles(args: unknown, timeoutMs: number) {
    const generation = this.nativeGeneration;
    if (!this.transport.available) {
      throw new InputFilesError("NOT_SENT", "Extension link unavailable before file send.");
    }
    const prepared = await prepareInputFiles(args, timeoutMs);
    if (generation !== this.nativeGeneration || !this.transport.available) {
      throw new InputFilesError("NOT_SENT", "Extension link changed before file send.");
    }
    return prepared;
  }

  private remainingFileTime(deadline: number): number {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new InputFilesError("TIMEOUT", "File preparation timed out before send.");
    }
    return remaining;
  }

  private async forwardFiles(
    client: ClientState,
    request: ReturnType<typeof SocketToolRequestFrameSchema.parse>,
  ): Promise<void> {
    const budget = request.timeout_ms ?? SOCKET_DEFAULT_TIMEOUT_MS;
    const deadline = Date.now() + budget;
    try {
      const args = await this.prepareFiles(request.args, budget);
      if (client.socket.destroyed || !this.clients.has(client.clientId)) return;
      this.forwardRequest(client, { ...request, args,
        timeout_ms: this.remainingFileTime(deadline) });
    } catch (error) {
      this.writeError(client, request.id,
        error instanceof InputFilesError ? error.code : "TOOL_ERROR",
        error instanceof Error ? error.message : String(error));
    }
  }

  private forwardRequest(
    client: ClientState,
    request: ReturnType<typeof SocketToolRequestFrameSchema.parse>,
  ): void {
    if (!this.transport.available) {
      this.writeError(
        client,
        request.id,
        "NOT_SENT",
        "The extension link is unavailable. The request was not sent.",
      );
      return;
    }
    const prefixedId = `c${client.clientId}:${++this.nextRequestId}:${request.id}`;
    const timer = setTimeout(
      () => this.timeoutRequest(prefixedId),
      request.timeout_ms ?? SOCKET_DEFAULT_TIMEOUT_MS,
    );
    this.pending.set(prefixedId, {
      passwordTarget: request.tool === "set_password_from_file"
        ? Number(request.args.backendNodeId) : undefined,
      client,
      originalId: request.id,
      timer,
    });
    try {
      this.transport.send({ ...request, id: prefixedId });
    } catch (error) {
      clearTimeout(timer);
      this.pending.delete(prefixedId);
      const message = request.tool === "set_password_from_file"
        ? "Password request was not sent."
        : error instanceof Error ? error.message : String(error);
      this.writeError(client, request.id, "NOT_SENT", message);
    }
  }

  private timeoutRequest(prefixedId: string): void {
    const pending = this.pending.get(prefixedId);
    if (!pending) {
      return;
    }
    this.pending.delete(prefixedId);
    this.writeError(
      pending.client,
      pending.originalId,
      "TIMEOUT",
      "The extension did not respond before the request timeout.",
    );
  }

  private async sendRelayRequest(
    frame: Record<string, unknown>,
    timeoutMs: number,
    passwordTarget?: number,
  ): Promise<Record<string, unknown>> {
    if (!this.transport.available) {
      throw new Error("Native messaging link is unavailable.");
    }
    const id = String(frame.id);
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRelay.delete(id);
        reject(new Error(`Native request timed out: ${id}`));
      }, timeoutMs);
      this.pendingRelay.set(id, { reject, resolve, timer, passwordTarget });
      try {
        this.transport.send(frame);
      } catch (error) {
        clearTimeout(timer);
        this.pendingRelay.delete(id);
        reject(passwordTarget === undefined
          ? error instanceof Error ? error : new Error(String(error))
          : new Error("Password request was not sent."));
      }
    });
  }

  private routeNativeMessage(raw: unknown): void {
    const id = this.extractId(raw);
    const passwordTarget = id ? this.pending.get(id)?.passwordTarget
      ?? this.pendingRelay.get(id)?.passwordTarget : undefined;
    if (id && passwordTarget !== undefined) {
      this.routeToolResponse(passwordResponse(raw, id, passwordTarget));
      return;
    }
    const result = NativeIncomingFrameSchema.safeParse(raw);
    if (!result.success) {
      this.settleInvalidNativeResponse(raw, "Invalid extension response payload or frame.");
      return;
    }
    const frame = result.data;
    if (frame.type === "profile_register") return;
    switch (frame.type) {
      case "heartbeat":
        this.emit("nativeHeartbeat");
        return;
      case "cdp_event":
        this.emit("cdpEvent", frame);
        return;
      case "cdp_result":
        this.settleRelayResult(frame);
        return;
      case "tool_response":
        this.routeToolResponse(frame);
    }
  }

  private routeToolResponse(response: ToolResponseFrame): void {
    if (this.settleRelayResult(response)) {
      return;
    }
    const pending = this.pending.get(response.id);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(response.id);
    const clientResponse: ToolResponseFrame = {
      ...response,
      id: pending.originalId,
    };
    this.writeFrame(pending.client, clientResponse);
  }

  private settleRelayResult(
    result: ToolResponseFrame | CdpResultFrame,
  ): boolean {
    const pending = this.pendingRelay.get(result.id);
    if (!pending) {
      return false;
    }
    clearTimeout(pending.timer);
    this.pendingRelay.delete(result.id);
    if ("error" in result) {
      pending.reject(new Error(result.error.message));
    } else {
      pending.resolve(result.payload);
    }
    return true;
  }

  private settleInvalidNativeResponse(raw: unknown, detail: string): void {
    const id = this.extractId(raw);
    const relayPending = id ? this.pendingRelay.get(id) : undefined;
    if (id && relayPending) {
      clearTimeout(relayPending.timer);
      this.pendingRelay.delete(id);
      relayPending.reject(new Error(`Invalid extension response: ${detail}`));
      return;
    }
    const pending = id ? this.pending.get(id) : undefined;
    if (!id || !pending) {
      this.emit("nativeError", new Error(detail));
      return;
    }
    clearTimeout(pending.timer);
    this.pending.delete(id);
    this.writeError(
      pending.client,
      pending.originalId,
      "TOOL_ERROR",
      `Invalid extension response: ${detail}`,
    );
  }

  private rejectInFlight(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      this.writeError(
        pending.client,
        pending.originalId,
        "SENT_LINK_LOST",
        [
          "The extension link was lost after send.",
          "Confirm side effects with a screenshot before retrying.",
        ].join(" "),
      );
    }
    this.pending.clear();
    for (const pending of this.pendingRelay.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Native messaging link disconnected."));
    }
    this.pendingRelay.clear();
    this.emit("nativeDisconnect");
  }

  private removeClient(client: ClientState): void {
    this.clients.delete(client.clientId);
    for (const [id, pending] of this.pending) {
      if (pending.client === client) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
      }
    }
  }

  private clearPending(): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
    }
    this.pending.clear();
    for (const pending of this.pendingRelay.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Bridge stopped."));
    }
    this.pendingRelay.clear();
  }

  private writeError(
    client: ClientState,
    id: string,
    code: ErrorCode,
    message: string,
  ): void {
    this.writeFrame(client, {
      id,
      type: "tool_response",
      error: { code, message },
    });
  }

  private writeFrame(client: ClientState, frame: unknown): void {
    if (client.socket.destroyed) {
      return;
    }
    try {
      if (!writeFrameToSocket(client.socket, frame)) {
        this.emit(
          "clientError",
          new Error("Client disconnected due to outbound backpressure."),
        );
      }
    } catch (error) {
      this.emit("clientError", error);
      client.socket.destroy();
    }
  }

  private async listen(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.socketPath);
    });
  }

  private async closeServer(): Promise<void> {
    if (!this.server.listening) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  private extractId(raw: unknown): string | undefined {
    if (typeof raw !== "object" || raw === null || !("id" in raw)) {
      return undefined;
    }
    return typeof raw.id === "string" && raw.id.length > 0 ? raw.id : undefined;
  }
}

function bestEffortExtractId(line: string): string | undefined {
  try {
    const raw: unknown = JSON.parse(line);
    if (typeof raw === "object" && raw !== null && "id" in raw) {
      return typeof raw.id === "string" && raw.id.length > 0
        ? raw.id
        : undefined;
    }
  } catch {
    const match = line.match(
      /^\s*\{\s*"id"\s*:\s*("(?:\\.|[^"\\])*")/,
    );
    if (match?.[1]) {
      try {
        const id: unknown = JSON.parse(match[1]);
        return typeof id === "string" && id.length > 0 ? id : undefined;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}
