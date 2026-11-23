import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import type { EnvironmentState } from "./environment.js";
import { WindowlessCdp } from "./windowless-cdp.js";

export const mieExtensionId = "lbgaeeehmhdbijkgjbeibnnbfonaafde";
export const optionsUrl = `chrome-extension://${mieExtensionId}/options.html`;

export async function diagnosticCdp(state: EnvironmentState) {
  const lines = (await readFile(`${state.profileDirectory}/DevToolsActivePort`,
    "utf8")).trim().split("\n");
  return WindowlessCdp.connect(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
}

export async function diagnosticPage(cdp: WindowlessCdp, url: string) {
  const created = await cdp.send("Target.createTarget", { url });
  const attached = await cdp.send("Target.attachToTarget", {
    targetId: created.targetId, flatten: true,
  });
  const sessionId = z.string().parse(attached.sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  return sessionId;
}

export async function extensionState(cdp: WindowlessCdp, ui: string) {
  return cdp.evaluate(ui, `chrome.developerPrivate.getExtensionsInfo({
    includeDisabled:true, includeTerminated:true
  }).then(items => items.map(item => ({
    id:item.id, name:item.name, state:item.state, location:item.location,
    disableReasons:item.disableReasons, manifestErrors:item.manifestErrors,
    runtimeErrors:item.runtimeErrors, views:item.views
  })))`);
}

export async function installCommandTrace(cdp: WindowlessCdp, worker: string) {
  await cdp.evaluate(worker, `(() => {
    globalThis.diagnosticCommands = [];
    const original = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = (...args) => {
      const entry = { target:args[0], method:args[1], params:args[2],
        startedAt:Date.now(), finishedAt:null, error:null };
      diagnosticCommands.push(entry);
      const result = original(...args);
      result.then(value => {
        entry.finishedAt = Date.now();
        entry.result = value && value.data ? {dataLength:value.data.length} : value;
      }, error => {entry.finishedAt=Date.now();entry.error=String(error);});
      return result;
    };
    return true;
  })()`);
}

export async function writeDiagnosticTrace(cdp: WindowlessCdp, directory: string) {
  await writeFile(`${directory}/native-cdp.json`, JSON.stringify(cdp.trace, null, 2));
}
