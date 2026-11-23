#!/usr/bin/env node

import { constants } from "node:fs";
import { access, chmod, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const HOST_NAME = "im.mie.bridge";
const EXTENSION_ID = "lbgaeeehmhdbijkgjbeibnnbfonaafde";

const OptionsSchema = z.object({
  extensionId: z.string().regex(/^[a-p]{32}$/),
  runtimeDirectory: z.string().refine(path.isAbsolute),
  stateFile: z.string().refine(path.isAbsolute).optional(),
  targetDirectory: z.string().refine(path.isAbsolute),
});

function argumentValue(argumentsList, name) {
  const prefix = `--${name}=`;
  const argument = argumentsList.find((value) => value.startsWith(prefix));
  return argument?.slice(prefix.length);
}

function defaultTargetDirectory() {
  switch (process.platform) {
    case "darwin":
      return path.join(
        os.homedir(),
        "Library",
        "Application Support",
        "Google",
        "Chrome",
        "NativeMessagingHosts",
      );
    case "linux":
      throw new Error("Linux native host installation is not implemented yet.");
    case "win32":
      throw new Error("Windows native host installation is not implemented yet.");
    default:
      throw new Error(`Unsupported platform: ${process.platform}`);
  }
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

async function main() {
  const scriptPath = fileURLToPath(import.meta.url);
  const packageDirectory = path.resolve(path.dirname(scriptPath), "..");
  const options = OptionsSchema.parse({
    extensionId: argumentValue(process.argv.slice(2), "extension-id") ?? EXTENSION_ID,
    runtimeDirectory:
      argumentValue(process.argv.slice(2), "runtime-dir") ??
      path.join(os.homedir(), "Library", "Application Support", "mie", "native-host"),
    stateFile: argumentValue(process.argv.slice(2), "state-file"),
    targetDirectory:
      argumentValue(process.argv.slice(2), "target-dir") ?? defaultTargetDirectory(),
  });
  const bridgeEntry = path.join(packageDirectory, "dist", "index.js");
  await access(bridgeEntry, constants.R_OK);
  await mkdir(options.runtimeDirectory, { recursive: true, mode: 0o700 });
  await mkdir(options.targetDirectory, { recursive: true, mode: 0o700 });

  const wrapperPath = path.join(options.runtimeDirectory, "mie-bridge-host");
  const wrapper = [
    "#!/bin/sh",
    `exec ${shellQuote(process.execPath)} ${shellQuote(bridgeEntry)} \"$@\"`,
    "",
  ].join("\n");
  await writeFile(wrapperPath, wrapper, { mode: 0o700 });
  await chmod(wrapperPath, 0o700);

  const manifestPath = path.join(options.targetDirectory, `${HOST_NAME}.json`);
  const manifest = {
    name: HOST_NAME,
    description: "mie Native Messaging Bridge",
    path: wrapperPath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${options.extensionId}/`],
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    mode: 0o600,
  });

  if (options.stateFile) {
    await mkdir(path.dirname(options.stateFile), { recursive: true, mode: 0o700 });
    await writeFile(
      options.stateFile,
      `${JSON.stringify({ manifestPath, wrapperPath }, null, 2)}\n`,
      { mode: 0o600 },
    );
  }
  process.stdout.write(`Installed ${HOST_NAME} at ${manifestPath}.\n`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Native host installation failed: ${message}\n`);
  process.exitCode = 1;
});
