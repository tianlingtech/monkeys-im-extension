import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { exampleClient } from "./example-needs-client.js";
import { readCdpEndpoint, type EnvironmentState } from "./environment.js";
import type { WindowlessCdp } from "./windowless-cdp.js";
import { diagnosticPage, extensionState, mieExtensionId, optionsUrl }
  from "./browser-failure-observer.js";
import { FocusObserver } from "./focus-observer.js";
import { auditReload } from "./followups-audit-cases.js";
import { Harness } from "./user-needs-harness.js";

async function bridgeState(state: EnvironmentState) {
  let client: Awaited<ReturnType<typeof exampleClient>> | undefined;
  try {
    client = await exampleClient(state.socketPath);
    return await client.request("tabs_context", { includeClosed: true });
  } catch (error) { return { error: String(error) }; }
  finally { client?.close(); }
}

async function uiReload(cdp: WindowlessCdp, ui: string) {
  return cdp.evaluate(ui, `(() => {
    const manager = document.querySelector('extensions-manager');
    const list = manager.shadowRoot.querySelector('extensions-item-list');
    const items = [...list.shadowRoot.querySelectorAll('extensions-item')];
    const item = items.find(element => element.id === '${mieExtensionId}'
      || element.data?.id === '${mieExtensionId}');
    if (!item) throw new Error('MIE extension UI item not found');
    const button = item.shadowRoot.querySelector('#dev-reload-button');
    if (!button) throw new Error('MIE extension UI reload button not found');
    button.click(); return {id:item.id, action:'UI reload click'};
  })()`);
}

export async function diagnoseReload(cdp: WindowlessCdp, state: EnvironmentState,
  directory: string, method: "runtime" | "ui") {
  const ui = await diagnosticPage(cdp, "chrome://extensions/");
  await cdp.send("ServiceWorker.enable", {}, ui);
  if (method === "ui" || process.argv.includes("--developer-mode")) {
    await cdp.evaluate(ui, `(() => {
      chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true});
      return true;
    })()`);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (process.argv.includes("--developer-mode-off")) {
    await cdp.evaluate(ui, `(() => {
      chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:false});
      return true;
    })()`);
  }
  const options = await diagnosticPage(cdp, optionsUrl);
  await new Promise(resolve => setTimeout(resolve, 700));
  const evidence: unknown[] = [{ phase: "before", at: Date.now(),
    extensions: await extensionState(cdp, ui),
    targets: await cdp.send("Target.getTargets"), bridge: await bridgeState(state),
    runtimeId: await cdp.evaluate(options, "chrome.runtime.id"),
  }];
  await writeFile(`${directory}/reload.json`, JSON.stringify(evidence, null, 2));
  if (method === "ui") {
    evidence.push({ trigger: await uiReload(cdp, ui), at: Date.now() });
  } else {
    evidence.push({ trigger: await cdp.evaluate(options, `(() => {
      setTimeout(() => chrome.runtime.reload(), 100); return 'runtime.reload';
    })()`), at: Date.now() });
  }
  for (const delay of [1000, 4000]) {
    await new Promise(resolve => setTimeout(resolve, delay));
    evidence.push({ phase: "after", at: Date.now(),
      extensions: await extensionState(cdp, ui),
      targets: await cdp.send("Target.getTargets"), bridge: await bridgeState(state),
    });
    await writeFile(`${directory}/reload.json`, JSON.stringify(evidence, null, 2));
  }
  const wake = await diagnosticPage(cdp, optionsUrl);
  await new Promise(resolve => setTimeout(resolve, 1000));
  evidence.push({ phase: "after-options-wake", at: Date.now(),
    extensions: await extensionState(cdp, ui),
    targets: await cdp.send("Target.getTargets"), bridge: await bridgeState(state),
    page: await cdp.evaluate(wake,
      "({url:location.href,title:document.title,text:document.body.innerText})"),
  });
  await writeFile(`${directory}/reload.json`, JSON.stringify(evidence, null, 2));
}

export async function diagnoseRelayReload(cdp: WindowlessCdp,
  state: EnvironmentState, directory: string) {
  const client = await exampleClient(state.socketPath);
  let relay: FocusObserver | undefined;
  const evidence: unknown[] = [];
  try {
    const ui = await diagnosticPage(cdp,"chrome://extensions/");
    evidence.push({profileConfiguration:await cdp.evaluate(ui,
      "chrome.developerPrivate.getProfileConfiguration()"),
      extensions:await extensionState(cdp,ui)});
    const sessionId = randomUUID();
    const seed = await client.request("tabs_create", {sessionId});
    await client.request("tabs_close", {tabIds:[seed.tabId],sessionId});
    const retained = z.number().parse((await client.request("tabs_create",
      {sessionId})).tabId);
    relay = await FocusObserver.connect(
      (await readCdpEndpoint(state.cdpEndpointPath)).wsEndpoint);
    await relay.prepare();
    const before = await cdp.send("Target.getTargets");
    evidence.push({before,context:await client.request("tabs_context",
      {includeClosed:true})});
    const h = new Harness(client,retained,retained,"about:blank","about:blank",
      directory,state.pid);
    try { await auditReload(h,relay); }
    catch(error) {
      evidence.push({reloadError:String(error),
        extensions:await extensionState(cdp,ui),
        targets:await cdp.send("Target.getTargets"),
        profileConfiguration:await cdp.evaluate(ui,
          "chrome.developerPrivate.getProfileConfiguration()")});
      throw error;
    }
    evidence.push(...h.evidence);
    const context = await client.request("tabs_context",{includeClosed:true});
    assert.deepEqual(context.closedTabs,[]);
    assert.ok(z.array(z.object({tabId:z.number()})).parse(context.tabs)
      .some(tab=>tab.tabId===retained));
    const after = await cdp.send("Target.getTargets");
    const workerId = (value: unknown) => z.object({targetInfos:z.array(z.object({
      targetId:z.string(),url:z.string(),type:z.string(),
    }))}).parse(value).targetInfos.find(target=>target.type === "service_worker"
      && target.url === `chrome-extension://${mieExtensionId}/background.js`)?.targetId;
    assert.ok(workerId(before));
    assert.ok(workerId(after));
    assert.notEqual(workerId(before),workerId(after));
    evidence.push({after,context,retained,verdict:"PASS"});
  } finally {
    relay?.close();client.close();
    await writeFile(`${directory}/relay-reload.json`,JSON.stringify(evidence,null,2));
  }
}
