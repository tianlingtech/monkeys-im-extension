import { z } from "zod";
import {
  PASSWORD_ERROR_MESSAGES, PreparedPasswordInputSchema,
  type PasswordErrorCode,
} from "@mie/tool-defs/schemas";

import { debuggerManager } from "../debugger.js";
import { ToolError } from "../errors.js";
import { FrameTreeSchema } from "./frame-discovery.js";

type Input = z.infer<typeof PreparedPasswordInputSchema>;
const WorldSchema = z.object({ executionContextId: z.number().int().positive() });
const ObjectSchema = z.object({ object: z.object({ objectId: z.string().min(1) }) });
const ResultSchema = z.object({
  exceptionDetails: z.never().optional(),
  result: z.object({ value: z.enum(["ok", "target_mismatch", "failed"]) }),
});

export function setPasswordValue(
  this: HTMLInputElement, secret: string, origin: string, pathname: string,
): "ok" | "target_mismatch" | "failed" {
  try {
    if (window.top !== window || !this.isConnected
      || this.ownerDocument !== document || !(this instanceof HTMLInputElement)
      || this.type !== "password" || location.origin !== origin
      || location.pathname !== pathname || this.matches(":disabled")
      || this.readOnly) return "target_mismatch";
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")
      ?.set;
    if (!setter) return "failed";
    setter.call(this, secret);
    if (this.value !== secret) return "failed";
    this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    this.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return this.isConnected && this.ownerDocument === document
      && this.type === "password" && location.origin === origin
      && location.pathname === pathname && this.value === secret ? "ok" : "failed";
  } catch {
    return "failed";
  }
}

function failure(code: PasswordErrorCode): ToolError {
  return new ToolError(code, PASSWORD_ERROR_MESSAGES[code]);
}

async function resolvePassword(input: Input): Promise<string> {
  const { frameTree: { frame } } = FrameTreeSchema.parse(
    await debuggerManager.send(input.tabId, "Page.getFrameTree"),
  );
  const world = WorldSchema.parse(await debuggerManager.command(
    { tabId: input.tabId }, "Page.createIsolatedWorld", {
      frameId: frame.id, worldName: "mie-password-input",
    },
  ));
  const { object } = ObjectSchema.parse(await debuggerManager.command(
    { tabId: input.tabId }, "DOM.resolveNode", {
      backendNodeId: input.backendNodeId, executionContextId: world.executionContextId,
    },
  ));
  return object.objectId;
}

async function setPassword(input: Input): Promise<Record<string, unknown>> {
  const objectId = await resolvePassword(input);
  try {
    const raw = await debuggerManager.command({ tabId: input.tabId },
      "Runtime.callFunctionOn", {
        objectId, functionDeclaration: setPasswordValue.toString(),
        arguments: [{ value: input.secret }, { value: input.expectedOrigin },
          { value: input.expectedPathname }], returnByValue: true,
      });
    const result = ResultSchema.safeParse(raw);
    if (!result.success || result.data.result.value === "failed") {
      throw failure("SECRET_INPUT_FAILED");
    }
    if (result.data.result.value === "target_mismatch") {
      throw failure("SECRET_TARGET_MISMATCH");
    }
    return { ok: true, backendNodeId: input.backendNodeId };
  } finally {
    await debuggerManager.command({ tabId: input.tabId },
      "Runtime.releaseObject", { objectId });
  }
}

export async function setPasswordFromFile(raw: unknown): Promise<Record<string, unknown>> {
  try {
    const parsed = PreparedPasswordInputSchema.safeParse(raw);
    if (!parsed.success) throw failure("SECRET_INPUT_FAILED");
    return await setPassword(parsed.data);
  } catch (error) {
    if (error instanceof ToolError && error.code === "SECRET_TARGET_MISMATCH") {
      throw failure("SECRET_TARGET_MISMATCH");
    }
    throw failure("SECRET_INPUT_FAILED");
  }
}
