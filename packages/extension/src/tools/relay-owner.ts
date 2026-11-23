import { z } from "zod";

const STORAGE_KEY = "mie.relay-owner-ids";
const MAX_IDS = 100;
const IdsSchema = z.array(z.uuid());

let current: string | null = null;
const known = new Set<string>();

// Each relay connection owns the tabs it creates under a fresh id, so tabs
// left by an ended connection can be told apart from the live one.
export function beginRelayOwner(): string {
  current = crypto.randomUUID();
  known.add(current);
  void persist(current);
  return current;
}

export function endRelayOwner(): void {
  current = null;
}

export function currentRelayOwner(): string | null {
  return current;
}

export async function relayOwnerIds(): Promise<Set<string>> {
  return new Set([...await storedIds(), ...known]);
}

async function storedIds(): Promise<string[]> {
  const stored = await chrome.storage.session.get(STORAGE_KEY);
  return IdsSchema.parse(stored[STORAGE_KEY] ?? []);
}

async function persist(id: string): Promise<void> {
  try {
    const ids = [...await storedIds(), id].slice(-MAX_IDS);
    await chrome.storage.session.set({ [STORAGE_KEY]: ids });
  } catch (error) {
    console.warn("Relay owner id was not persisted.", error);
  }
}
