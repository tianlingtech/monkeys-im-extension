import os from "node:os";
import path from "node:path";
import { ProfileConfigSchema } from "./profiles.js";
import { getBridgeSocketPath } from "./socket-path.js";

export const PROFILE_REGISTRY_ENV = "MIE_PROFILE_REGISTRY_DIR";

export function getProfileRegistryDirectory(): string {
  const override = process.env[PROFILE_REGISTRY_ENV]?.trim();
  if (override && (!path.isAbsolute(override) || override.includes("\0"))) {
    throw new Error("Profile registry directory must be an absolute path.");
  }
  return override || path.join(os.homedir(), ".config", "mie", "profiles");
}

export function getProfileSocketPath(profile: { id: string; name: string }): string {
  const parsed = ProfileConfigSchema.parse(profile);
  if (parsed.name === "default") return getBridgeSocketPath();
  const uid = process.getuid?.() ?? os.userInfo().uid;
  return path.join("/tmp", `mie-${uid}-profiles`, parsed.id, "bridge.sock");
}
