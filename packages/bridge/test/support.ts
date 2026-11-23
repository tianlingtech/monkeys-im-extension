import { EventEmitter } from "node:events";
import net from "node:net";

import type { NativeTransportEvents } from "../src/native-messaging.js";

export class FakeNativeTransport
  extends EventEmitter<NativeTransportEvents>
{
  public available = true;
  public readonly sent: unknown[] = [];

  public send(message: unknown): void {
    if (!this.available) {
      throw new Error("Native link unavailable.");
    }
    this.sent.push(message);
  }

  public reply(message: unknown): void {
    this.emit("message", message);
  }

  public disconnect(): void {
    this.available = false;
    this.emit("disconnect");
  }
}

export class LineClient {
  private buffer = "";
  private readonly frames: unknown[] = [];
  private readonly waiters: Array<(frame: unknown) => void> = [];

  public constructor(public readonly socket: net.Socket) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onData(chunk));
  }

  public get queuedFrames(): number {
    return this.frames.length;
  }

  public write(frame: unknown): void {
    this.socket.write(`${JSON.stringify(frame)}\n`);
  }

  public writeRaw(line: string): void {
    this.socket.write(`${line}\n`);
  }

  public async read(): Promise<unknown> {
    const frame = this.frames.shift();
    if (frame !== undefined) {
      return frame;
    }
    return await new Promise((resolve) => this.waiters.push(resolve));
  }

  public close(): void {
    this.socket.destroy();
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let lineEnd = this.buffer.indexOf("\n");
    while (lineEnd >= 0) {
      const line = this.buffer.slice(0, lineEnd).trim();
      this.buffer = this.buffer.slice(lineEnd + 1);
      if (line) {
        this.push(JSON.parse(line) as unknown);
      }
      lineEnd = this.buffer.indexOf("\n");
    }
  }

  private push(frame: unknown): void {
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter(frame);
      return;
    }
    this.frames.push(frame);
  }
}

export async function connectClient(socketPath: string): Promise<LineClient> {
  const socket = net.createConnection(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return new LineClient(socket);
}
