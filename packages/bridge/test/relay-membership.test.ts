import { expect, it, vi } from "vitest";

import { BrowserModel, type CdpMessage } from "../src/relay/browser-model.js";

it.each([false, true])("does not resurrect a removed pending tab, reenter=%s", async (reenter) => {
  let resolveOld!: (value: Record<string, unknown>) => void;
  const old = new Promise<Record<string, unknown>>((resolve) => { resolveOld = resolve; });
  let calls = 0;
  const send = vi.fn(async (command, params) => {
    if (command === "chrome.debugger.attach" && ++calls === 1) return await old;
    if (params.method === "Target.getTargetInfo") {
      return { targetInfo: { targetId: "target-8", type: "page" } };
    }
    return {};
  });
  const messages: CdpMessage[] = [];
  const model = new BrowserModel(send, (event) => messages.push(event),
    () => undefined, { product: "Chrome/test" }, () => undefined);
  model.initialize({ tabs: [{ tabId: 8 }] });
  const initial = model.enableAutoAttach();
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  model.onTabRemoved(8);
  const reentered = reenter ? model.onTabCreated({ id: 8 }) : Promise.resolve();
  resolveOld({});
  await Promise.all([initial, reentered]);
  const attached = messages.filter((event) => event.method === "Target.attachedToTarget");
  expect(attached).toHaveLength(reenter ? 1 : 0);
  if (reenter) {
    expect(calls).toBe(2);
    await model.enableAutoAttach();
    expect(calls).toBe(2);
  }
});
