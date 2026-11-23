import net from "node:net";

import {
  PROTOCOL_VERSION,
  ToolResponseFrameSchema,
  type ToolResponseFrame,
} from "@mie/tool-defs/protocol";
import { z } from "zod";

const HelloFrameSchema = z.object({
  type: z.literal("hello"),
  protocol_version: z.literal(PROTOCOL_VERSION),
  bridge_version: z.string().regex(/^\d+\.\d+\.\d+$/),
  tool_defs_version: z.string().regex(/^\d+\.\d+\.\d+$/),
});

export class SocketClient {
  private buffer = "";
  private readonly frames: unknown[] = [];
  private readonly waiters: Array<(frame: unknown) => void> = [];
  private nextId = 0;

  private constructor(private readonly socket: net.Socket) {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => this.onData(chunk));
  }

  public static async connect(socketPath: string): Promise<SocketClient> {
    const socket = net.createConnection(socketPath);
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const client = new SocketClient(socket);
    HelloFrameSchema.parse(await client.readFrame());
    return client;
  }

  public async request(
    tool: string,
    args: Record<string, unknown>,
    timeoutMs = 30_000,
  ): Promise<Record<string, unknown>> {
    const id = String(++this.nextId);
    this.socket.write(
      `${JSON.stringify({
        id,
        type: "tool_request",
        tool,
        args,
        timeout_ms: timeoutMs,
      })}\n`,
    );
    const response = ToolResponseFrameSchema.parse(await this.readFrame());
    if (response.id !== id) {
      throw new Error(`Received response ${response.id} while waiting for ${id}.`);
    }
    return responsePayload(response);
  }

  public close(): void {
    this.socket.destroy();
  }

  private async readFrame(): Promise<unknown> {
    const frame = this.frames.shift();
    if (frame !== undefined) {
      return frame;
    }
    return await new Promise((resolve) => this.waiters.push(resolve));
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

function responsePayload(response: ToolResponseFrame): Record<string, unknown> {
  if ("error" in response) {
    throw new Error(`${response.error.code}: ${response.error.message}`);
  }
  return response.payload;
}
