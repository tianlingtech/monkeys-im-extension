import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import type { EnvironmentState } from "./environment.js";
import type { WindowlessCdp } from "./windowless-cdp.js";
import { diagnosticCdp, diagnosticPage } from "./browser-failure-observer.js";
import { restartOwned } from "./followups-restart.js";

function developerFields(value: unknown, path = ""): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => {
    const next = path ? `${path}.${key}` : key;
    return /developer/i.test(key) ? [[next,item]]
      : Object.entries(developerFields(item,next));
  }));
}

async function preferences(state: EnvironmentState) {
  const entries = [];
  for(const file of ["Preferences","Secure Preferences"]) {
    try {
      const value = z.record(z.string(),z.unknown()).parse(JSON.parse(
        await readFile(`${state.profileDirectory}/Default/${file}`,"utf8")));
      entries.push({file,fields:developerFields(value)});
    } catch(error) {
      if((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      entries.push({file,missing:true});
    }
  }
  return entries;
}

export async function diagnoseDeveloperPrefs(cdp: WindowlessCdp,
  state: EnvironmentState,directory: string) {
  const ui = await diagnosticPage(cdp,"chrome://extensions/");
  const evidence = [{phase:"before",prefs:await preferences(state),
    config:await cdp.evaluate(ui,"chrome.developerPrivate.getProfileConfiguration()")}];
  await cdp.evaluate(ui,`(() => {
    chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true});
    return true;
  })()`);
  await new Promise(resolve=>setTimeout(resolve,3000));
  evidence.push({phase:"after-toggle",prefs:await preferences(state),
    config:await cdp.evaluate(ui,"chrome.developerPrivate.getProfileConfiguration()")});
  cdp.close();
  const restarted = await restartOwned(state);
  await writeFile(`${directory}/restarted-owned.json`,JSON.stringify(restarted,null,2));
  const fresh = await diagnosticCdp(restarted);
  try {
    const page = await diagnosticPage(fresh,"chrome://extensions/");
    evidence.push({phase:"after-graceful-restart",prefs:await preferences(restarted),
      config:await fresh.evaluate(page,"chrome.developerPrivate.getProfileConfiguration()")});
  } finally {fresh.close();}
  await writeFile(`${directory}/developer-prefs.json`,JSON.stringify(evidence,null,2));
}
