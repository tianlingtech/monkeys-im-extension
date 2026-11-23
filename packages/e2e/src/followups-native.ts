import { access, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Browser, computeExecutablePath, detectBrowserPlatform }
  from "@puppeteer/browsers";
import { z } from "zod";
import type { EnvironmentState } from "./environment.js";
import { WindowlessCdp } from "./windowless-cdp.js";

// The environment already enables --remote-debugging-port=0; pin the build
// so DevToolsActivePort evidence comes from the expected Chrome.
export async function enableNativeDiagnostics() {
  const platform = detectBrowserPlatform();
  if (!platform) throw new Error("Unsupported browser platform.");
  const chrome = computeExecutablePath({ browser: Browser.CHROME, platform,
    buildId: "152.0.7977.82", cacheDir: resolve("packages/e2e/.cache/chrome") });
  await access(chrome);
  process.env.CHROME_BIN = chrome;
}

export async function nativeReloadEvidence(state: EnvironmentState,
  directory: string) {
  const port = (await readFile(`${state.profileDirectory}/DevToolsActivePort`,
    "utf8")).trim().split("\n");
  const cdp = await WindowlessCdp.connect(`ws://127.0.0.1:${port[0]}${port[1]}`);
  try {
    const targets = await cdp.send("Target.getTargets");
    const parsed = z.object({ targetInfos: z.array(z.object({
      type: z.string(), url: z.string(),
    })) }).parse(targets);
    const hasWorker = parsed.targetInfos.some(target =>
      target.type === "service_worker" && target.url.includes("lbgaeeehmh"));
    const storage = hasWorker ? await cdp.evaluate((await cdp.worker()).sessionId,
      "chrome.storage.session.get(null)") : null;
    await writeFile(`${directory}/reload-native.json`, JSON.stringify({
      targets, hasWorker, storage, trace: cdp.trace,
    }, null, 2));
  } finally { cdp.close(); }
}
