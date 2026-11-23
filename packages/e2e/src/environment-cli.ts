#!/usr/bin/env node

import { z } from "zod";

import { cleanEnvironment, startEnvironment } from "./environment.js";

const CommandSchema = z.enum(["start", "clean"]);

async function main(): Promise<void> {
  const command = CommandSchema.parse(process.argv[2]);
  if (command === "clean") {
    await cleanEnvironment();
    process.stdout.write("E2E environment cleaned.\n");
    return;
  }
  const state = await startEnvironment();
  process.stdout.write(
    `${JSON.stringify({
      pid: state.pid,
      socketPath: state.socketPath,
      cdpEndpointPath: state.cdpEndpointPath,
    })}\n`,
  );
}

main().catch((error) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`E2E environment command failed: ${message}\n`);
  process.exitCode = 1;
});
