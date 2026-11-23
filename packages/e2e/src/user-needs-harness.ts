import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { SocketClient } from "./socket-client.js";
import { extractRef } from "./extract-ref.js";

export const ObjectSchema = z.record(z.string(), z.unknown());
export const Inspection = z.object({
  tag: z.string(), role: z.string().nullable(), text: z.string(),
  value: z.string().nullable(), sensitive: z.boolean(),
  visible: z.boolean(), enabled: z.boolean(),
  attrs: z.record(z.string(), z.string()),
  clientWidth: z.number(), scrollWidth: z.number(),
  clientHeight: z.number(), scrollHeight: z.number(),
}).passthrough();
export const WaitResult = z.object({
  matched: z.boolean(), timedOut: z.boolean(), elapsedMs: z.number(),
  actual: ObjectSchema,
});
export type Case = { name: string; run: (h: Harness) => Promise<void> };

export class Harness {
  readonly evidence: unknown[] = [];
  constructor(
    readonly client: SocketClient, readonly tabId: number,
    readonly secondTab: number, readonly origin: string,
    readonly otherOrigin: string, readonly directory: string,
    readonly chromePid: number,
  ) {}

  async raw(tool: string, args: Record<string, unknown> = {}) {
    try {
      const result = await this.client.request(tool, { tabId: this.tabId, ...args });
      if (tool !== "computer" || args.action !== "screenshot") {
        this.evidence.push({ tool, args, result });
      }
      return result;
    } catch (error) {
      this.evidence.push({ tool, args, error: String(error) });
      throw error;
    }
  }

  async json(tool: string, args: Record<string, unknown> = {}) {
    const result = await this.raw(tool, args);
    const content = z.string().parse(result.content);
    return ObjectSchema.parse(JSON.parse(content));
  }

  async ref(role: string, label: string, frameId?: string) {
    const result = await this.raw("read_page", frameId ? { frameId } : {});
    return extractRef(z.string().parse(result.content), role, label);
  }

  async click(label: string) {
    await this.raw("computer", {
      action: "click", backendNodeId: await this.ref("button", label),
    });
  }

  async wait(args: Record<string, unknown>, matched = true) {
    const value = WaitResult.parse(await this.json("wait_for", {
      timeoutMs: 3000, ...args,
    }));
    assert.equal(value.matched, matched);
    assert.equal(value.timedOut, !matched);
    return value;
  }

  async inspect(role: string, label: string) {
    return Inspection.parse(await this.json("inspect_element", {
      backendNodeId: await this.ref(role, label),
    }));
  }

  async reset() {
    await this.raw("navigate", { url: this.origin, waitUntil: "load" });
  }

  async screenshot(name: string) {
    const image = z.object({ base64: z.string(), mimeType: z.literal("image/png") })
      .parse(await this.raw("computer", { action: "screenshot" }));
    await writeFile(`${this.directory}/${name}.png`,
      Buffer.from(image.base64, "base64"));
  }
}
