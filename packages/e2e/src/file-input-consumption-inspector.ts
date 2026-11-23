import { z } from "zod";
import { diagnosticCdp } from "./browser-failure-observer.js";
import type { EnvironmentState } from "./environment.js";
import type { WindowlessCdp } from "./windowless-cdp.js";

export const FileMetadata = z.object({ name: z.string(), size: z.number(),
  type: z.string(), lastModified: z.number() });
export const FileSnapshot = z.object({ mode: z.string(), changed: z.boolean(),
  events: z.array(z.object({ type: z.string(), trusted: z.boolean(),
    files: z.array(FileMetadata) })),
  deliveries: z.array(z.object({ type: z.string(), files: z.array(FileMetadata) })),
  originalConnected: z.boolean(), originalFiles: z.array(FileMetadata),
  currentFiles: z.array(FileMetadata) });

export class FileInputInspector {
  private constructor(readonly native: WindowlessCdp, readonly sessionId: string,
    readonly frameId: string, readonly world: string) {}

  static async connect(state: EnvironmentState, targetId: string, frameId: string,
    world: string) {
    const native = await diagnosticCdp(state);
    try {
      const sessionId = z.string().parse((await native.send("Target.attachToTarget", {
        targetId, flatten: true,
      })).sessionId);
      await native.send("Runtime.enable", {}, sessionId);
      return new FileInputInspector(native, sessionId, frameId, world);
    } catch (error) { native.close(); throw error; }
  }

  async listenerCounts() {
    const context = z.number().parse((await this.native.send("Page.createIsolatedWorld", {
      frameId: this.frameId, worldName: this.world,
    }, this.sessionId)).executionContextId);
    const output = [];
    for (const expression of ["window", "document"]) {
      const value = await this.native.send("Runtime.evaluate", { expression,
        contextId: context, returnByValue: false }, this.sessionId);
      const objectId = z.object({ objectId: z.string() }).parse(value.result).objectId;
      try {
        const result = await this.native.send("DOMDebugger.getEventListeners", {
          objectId,
        }, this.sessionId);
        const listeners = z.array(z.object({ type: z.string(), useCapture: z.boolean(),
          passive: z.boolean() }).passthrough()).parse(result.listeners);
        output.push({ expression, listeners: listeners.filter(row =>
          row.type === "input" || row.type === "change").map(row => ({
          type: row.type, capture: row.useCapture, passive: row.passive,
        })) });
      } finally {
        await this.native.send("Runtime.releaseObject", { objectId }, this.sessionId);
      }
    }
    return output;
  }

  close() { this.native.close(); }
}
