import os from "node:os";
import path from "node:path";

export interface BridgeSocketPathOptions {
  tmpDir?: string;
  uid?: number;
}

function currentUid(): number {
  if (typeof process.getuid === "function") {
    return process.getuid();
  }
  return os.userInfo().uid;
}

export function getBridgeSocketDirectory(
  options: BridgeSocketPathOptions = {},
): string {
  const tmpDir = options.tmpDir ?? os.tmpdir();
  const uid = options.uid ?? currentUid();
  return path.join(tmpDir, "mie-bridge", String(uid));
}

export function getBridgeSocketPath(
  options: BridgeSocketPathOptions = {},
): string {
  return path.join(getBridgeSocketDirectory(options), "bridge.sock");
}

export function getBridgeCdpEndpointPath(
  options: BridgeSocketPathOptions = {},
): string {
  return path.join(getBridgeSocketDirectory(options), "cdp.json");
}
