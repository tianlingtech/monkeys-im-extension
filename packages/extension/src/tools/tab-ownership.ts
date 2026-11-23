import { z } from "zod";

const key = (tabId: number) => `mie.tab-owner.${tabId}`;

export async function tabOwner(tabId: number): Promise<string | null> {
  const stored = await chrome.storage.session.get(key(tabId));
  const value: unknown = stored[key(tabId)];
  return value === undefined ? null : z.string().uuid().parse(value);
}

export async function setTabOwner(tabId: number, sessionId?: string): Promise<void> {
  if (sessionId !== undefined) {
    await chrome.storage.session.set({ [key(tabId)]: sessionId });
  }
}

export async function clearTabOwner(tabId: number): Promise<void> {
  await chrome.storage.session.remove(key(tabId));
}
