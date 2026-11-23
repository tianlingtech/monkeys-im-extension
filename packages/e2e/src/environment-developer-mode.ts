import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { WindowlessCdp } from "./windowless-cdp.js";

const ActivePortSchema = z.tuple([
  z.coerce.number().int().min(1).max(65535),
  z.string().regex(/^\/devtools\/browser\/[a-zA-Z0-9-]+$/),
]);

async function nativeEndpoint(profileDirectory: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  while (true) {
    try {
      const lines = (await readFile(path.join(profileDirectory,
        "DevToolsActivePort"), "utf8")).trim().split("\n");
      const [port, socketPath] = ActivePortSchema.parse(lines);
      return `ws://127.0.0.1:${port}${socketPath}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT"
        || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
}

async function waitForSettings(cdp: WindowlessCdp, sessionId: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const ready = await cdp.evaluate(sessionId,
      "typeof globalThis.chrome?.developerPrivate?.getProfileConfiguration === 'function'");
    if (ready === true) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("Chrome extension settings API did not become ready.");
}

export async function enableProfileDeveloperMode(profileDirectory: string) {
  const cdp = await WindowlessCdp.connect(await nativeEndpoint(profileDirectory));
  let targetId: string | undefined;
  try {
    const created = await cdp.send("Target.createTarget", {
      url: "chrome://extensions/", background: true,
    });
    targetId = z.string().min(1).parse(created.targetId);
    const attached = await cdp.send("Target.attachToTarget", {
      targetId, flatten: true,
    });
    const sessionId = z.string().min(1).parse(attached.sessionId);
    await waitForSettings(cdp, sessionId);
    const configured = await cdp.evaluate(sessionId, `(async () => {
      await chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true});
      return await chrome.developerPrivate.getProfileConfiguration();
    })()`);
    z.object({ inDeveloperMode: z.literal(true) }).parse(configured);
  } finally {
    try {
      if (targetId) await cdp.send("Target.closeTarget", { targetId });
    } finally { cdp.close(); }
  }
}
