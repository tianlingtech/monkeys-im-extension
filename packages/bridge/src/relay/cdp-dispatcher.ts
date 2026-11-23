import { z } from "zod";

import { BrowserModel, type CdpMessage } from "./browser-model.js";

const CdpCommandSchema = z
  .object({
    id: z.number().int().nonnegative(),
    method: z.string().min(1),
    params: z.record(z.string(), z.unknown()).default({}),
    sessionId: z.string().min(1).optional(),
  })
  .passthrough();

export class CdpDispatcher {
  public constructor(private readonly model: BrowserModel) {}

  public async dispatch(raw: unknown): Promise<CdpMessage> {
    const result = CdpCommandSchema.safeParse(raw);
    if (!result.success) {
      return {
        id: extractId(raw),
        error: { message: result.error.message },
      };
    }
    const command = result.data;
    try {
      return {
        id: command.id,
        sessionId: command.sessionId,
        result: await this.execute(command),
      };
    } catch (error) {
      return {
        id: command.id,
        sessionId: command.sessionId,
        error: {
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  private async execute(
    command: z.infer<typeof CdpCommandSchema>,
  ): Promise<Record<string, unknown>> {
    if (!command.sessionId) {
      const handled = await this.executeRoot(command.method, command.params);
      if (handled) {
        return handled;
      }
      return await this.model.sendBrowserCommand(command.method, command.params);
    }
    return await this.model.sendCommand(
      command.sessionId,
      command.method,
      command.params,
    );
  }

  private async executeRoot(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown> | undefined> {
    switch (method) {
      case "Browser.getVersion":
        return await this.model.getBrowserVersion();
      case "Browser.setDownloadBehavior":
        return {};
      case "Target.setAutoAttach":
        await this.model.enableAutoAttach();
        return {};
      case "Target.createTarget":
        return await this.model.createTarget(stringParam(params.url));
      case "Target.closeTarget":
        return await this.model.closeTarget(stringParam(params.targetId));
      case "Target.getTargetInfo": {
        const targetInfo = this.model.getTargetInfo(
          undefined,
          stringParam(params.targetId),
        );
        return targetInfo ? { targetInfo } : {};
      }
      default:
        return undefined;
    }
  }
}

function stringParam(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function extractId(raw: unknown): number {
  if (typeof raw === "object" && raw !== null && "id" in raw) {
    return typeof raw.id === "number" ? raw.id : 0;
  }
  return 0;
}
