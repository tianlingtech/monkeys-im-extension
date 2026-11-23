import type { ConnectOverCDPTransport } from "playwright-core";
import { z } from "zod";

const MessageSchema = z.record(z.string(), z.unknown());
const ChildAttachmentSchema = z.object({
  method: z.literal("Target.attachedToTarget"),
  sessionId: z.string().min(1),
  params: z.object({
    sessionId: z.string().min(1),
    targetInfo: z.object({
      type: z.literal("iframe"),
      url: z.string(),
      targetId: z.string().min(1),
    }),
  }),
});

export class ObservedCdpTransport implements ConnectOverCDPTransport {
  public onmessage?: (message: object) => void;
  public onclose?: (reason?: string) => void;
  public readonly childAttachments: Array<z.infer<typeof ChildAttachmentSchema>> = [];

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      setImmediate(() => this.dispatch(event.data));
    });
    socket.addEventListener("close", (event) => this.onclose?.(event.reason));
    socket.addEventListener("error", () => {
      console.error("CDP transport socket failed.");
      socket.close();
    });
  }

  private dispatch(data: unknown): void {
    try {
      const message = MessageSchema.parse(JSON.parse(z.string().parse(data)));
      const attachment = ChildAttachmentSchema.safeParse(message);
      if (attachment.success) {
        this.childAttachments.push(attachment.data);
      }
      this.onmessage?.(message);
    } catch (error) {
      console.error("CDP transport message failed.", error);
      this.socket.close();
    }
  }

  public static async connect(wsEndpoint: string): Promise<ObservedCdpTransport> {
    const socket = new WebSocket(wsEndpoint);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => {
        reject(new Error("CDP transport connection failed."));
      }, { once: true });
    });
    return new ObservedCdpTransport(socket);
  }

  public send(message: object): void {
    this.socket.send(JSON.stringify(message));
  }

  public close(): void {
    this.socket.close();
  }
}
