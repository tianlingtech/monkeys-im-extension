#!/usr/bin/env node

import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

import {
  ProfileDiscoveryRecordSchema, ProfileNameSchema,
} from "@mie/tool-defs/profiles";
import { getProfileRegistryDirectory } from "@mie/tool-defs/profile-paths";

const EndpointFileSchema = z.object({
  httpEndpoint: z.url(), wsEndpoint: z.url(),
});

export interface ResolvedCdpEndpoint {
  profile: string;
  httpEndpoint: string;
  wsEndpoint: string;
}

export async function resolveCdpEndpoint(
  name: string, root = getProfileRegistryDirectory(),
): Promise<ResolvedCdpEndpoint> {
  const parsedName = ProfileNameSchema.safeParse(name);
  if (!parsedName.success) throw new Error(`Invalid profile name: ${name}`);
  const profile = parsedName.data;
  const files = (await fs.readdir(root)).filter((file) => file.endsWith(".json"));
  for (const file of files) {
    const parsed = ProfileDiscoveryRecordSchema.safeParse(
      JSON.parse(await fs.readFile(path.join(root, file), "utf8")));
    if (!parsed.success || parsed.data.profile.name !== profile) continue;
    if (!isAlive(parsed.data.pid)) continue;
    const endpoint = EndpointFileSchema.parse(
      JSON.parse(await fs.readFile(parsed.data.cdpEndpointPath, "utf8")));
    return { profile, ...endpoint };
  }
  throw new Error(`Profile ${profile} is not online.`);
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

async function main(argv: string[]): Promise<void> {
  const index = argv.indexOf("--profile");
  const name = index >= 0 ? argv[index + 1] : "default";
  if (name === undefined || argv.length !== (index >= 0 ? 2 : 0)) {
    throw new Error("Usage: mie-cdp-endpoint [--profile <name>]");
  }
  process.stdout.write(`${JSON.stringify(await resolveCdpEndpoint(name))}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(
  await fs.realpath(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
