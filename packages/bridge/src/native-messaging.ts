import { EventEmitter } from "node:events";
import type { Readable, Writable } from "node:stream";

const HEADER_BYTES = 4;
const MAX_NATIVE_MESSAGE_BYTES = 64 * 1024 * 1024;

export interface NativeTransportEvents {
  disconnect: [];
  heartbeat: [];
  message: [unknown];
  protocolError: [Error];
}

export type NativeTransport = EventEmitter<NativeTransportEvents> & {
  readonly available: boolean;
  send(message: unknown): void;
};

export class NativeMessagingTransport
  extends EventEmitter<NativeTransportEvents>
{
  private buffer = Buffer.alloc(0);
  private connected = false;

  public constructor(
    private readonly input: Readable,
    private readonly output: Writable,
  ) {
    super();
  }

  public get available(): boolean {
    return this.connected && !this.output.destroyed;
  }

  public start(): void {
    if (this.connected) {
      return;
    }
    this.connected = true;
    this.input.on("data", this.onData);
    this.input.once("end", this.onDisconnect);
    this.input.once("error", this.onInputError);
    this.output.once("error", this.onOutputError);
  }

  public send(message: unknown): void {
    if (!this.available) {
      throw new Error("Native messaging link is unavailable.");
    }
    const body = Buffer.from(JSON.stringify(message), "utf8");
    if (body.length > 1024 * 1024) {
      throw new Error("Native messaging response exceeds 1 MiB.");
    }
    const header = Buffer.alloc(HEADER_BYTES);
    header.writeUInt32LE(body.length, 0);
    this.output.write(Buffer.concat([header, body]));
  }

  public close(): void {
    this.disconnect();
    this.input.off("data", this.onData);
    this.input.off("end", this.onDisconnect);
    this.input.off("error", this.onInputError);
    this.output.off("error", this.onOutputError);
  }

  private readonly onData = (chunk: Buffer): void => {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.pump();
  };

  private readonly onDisconnect = (): void => {
    this.disconnect();
  };

  private readonly onInputError = (error: Error): void => {
    this.emit("protocolError", error);
    this.disconnect();
  };

  private readonly onOutputError = (error: Error): void => {
    this.emit("protocolError", error);
    this.disconnect();
  };

  private disconnect(): void {
    if (!this.connected) {
      return;
    }
    this.connected = false;
    this.emit("disconnect");
  }

  private pump(): void {
    while (this.buffer.length >= HEADER_BYTES) {
      const bodyLength = this.buffer.readUInt32LE(0);
      if (bodyLength > MAX_NATIVE_MESSAGE_BYTES) {
        this.emit(
          "protocolError",
          new Error(`Native message length ${bodyLength} exceeds the limit.`),
        );
        this.disconnect();
        return;
      }
      if (this.buffer.length < HEADER_BYTES + bodyLength) {
        return;
      }
      const body = this.buffer.subarray(HEADER_BYTES, HEADER_BYTES + bodyLength);
      this.buffer = this.buffer.subarray(HEADER_BYTES + bodyLength);
      this.parseBody(body);
    }
  }

  private parseBody(body: Buffer): void {
    try {
      const message: unknown = JSON.parse(body.toString("utf8"));
      if (
        typeof message === "object" &&
        message !== null &&
        "type" in message &&
        message.type === "heartbeat"
      ) {
        this.emit("heartbeat");
      }
      this.emit("message", message);
    } catch (error) {
      const reason = error instanceof Error ? error : new Error(String(error));
      this.emit("protocolError", reason);
    }
  }
}
