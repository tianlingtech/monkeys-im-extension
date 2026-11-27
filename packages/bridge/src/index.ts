#!/usr/bin/env node

import path from "node:path";
import { realpath } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import {
  getBridgeCdpEndpointPath,
  getBridgeSocketPath,
} from "@mie/tool-defs";

import { BridgeProtocolServer } from "./bridge-server.js";
import { HeartbeatWatchdog } from "./heartbeat.js";
import { NativeMessagingTransport } from "./native-messaging.js";
import { RelayServer } from "./relay/relay-server.js";
import { getProfileSocketPath } from "@mie/tool-defs/profile-paths";
import { ProfileConflictError, ProfileRegistration,
  ensurePrivateDirectory } from "./profile-registration.js";
import { waitForProfile } from "./profile-startup.js";
import { LiveSocketError } from "./socket.js";

export interface BridgeProcessOptions {
  passwordGrantsPath?: string;
  cdpEndpointPath?: string;
  exit?: (exitCode: number) => never;
  heartbeatTimeoutMs?: number;
  socketPath?: string;
  requireProfileRegistration?: boolean;
  profileRegistryDirectory?: string;
}

export async function runBridge(
  options: BridgeProcessOptions = {},
): Promise<void> {
  const exit = options.exit ?? process.exit;
  const transport = new NativeMessagingTransport(process.stdin, process.stdout);
  const registered = options.requireProfileRegistration ?? !options.socketPath;
  const pendingProfile = registered ? waitForProfile(transport) : undefined;
  transport.start();
  const profile = await pendingProfile;
  const socketPath = options.socketPath
    ?? (profile ? getProfileSocketPath(profile) : getBridgeSocketPath());
  const endpointPath = options.cdpEndpointPath
    ?? (options.socketPath || profile?.name !== "default"
      ? path.join(path.dirname(socketPath), "cdp.json") : getBridgeCdpEndpointPath());
  const registration = profile ? new ProfileRegistration(
    profile, socketPath, endpointPath, options.profileRegistryDirectory,
  ) : undefined;
  const server = new BridgeProtocolServer(
    transport,
    socketPath,
    options.passwordGrantsPath,
    registration?.record.profile,
  );
  const reportError = (error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`CDP relay error: ${message}\n`);
  };
  const relay = new RelayServer(
    server,
    endpointPath,
    reportError,
  );
  const watchdog = new HeartbeatWatchdog(
    options.heartbeatTimeoutMs ?? 60_000,
    () => {
      process.stderr.write("Extension heartbeat timed out.\n");
      void shutdown(1);
    },
  );
  let shuttingDown = false;

  const shutdown = async (exitCode: number): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    watchdog.stop();
    const relayResult = await relay.stop().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    transport.close();
    const serverResult = await server.stop().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const errors = [relayResult, serverResult].flatMap((result) => {
      return result.ok ? [] : [result.error];
    });
    try { await registration?.stop(); } catch (error) { errors.push(error); }
    if (errors.length > 0) {
      const detail = errors
        .map((error) => (error instanceof Error ? error.message : String(error)))
        .join("; ");
      process.stderr.write(`Bridge shutdown failed: ${detail}\n`);
      exit(1);
    }
    exit(exitCode);
  };

  transport.on("heartbeat", () => watchdog.beat());
  transport.on("protocolError", (error) => {
    process.stderr.write(`Native messaging error: ${error.message}\n`);
  });
  transport.on("disconnect", () => {
    void shutdown(0);
  });
  server.on("error", (error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Bridge server error: ${message}\n`);
  });
  server.on("clientError", (error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Bridge client error: ${message}\n`);
  });
  server.on("nativeError", (error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Extension frame error: ${message}\n`);
  });

  watchdog.start();
  try {
    const start = async () => {
      if (profile?.name !== "default" && !options.socketPath) {
        await ensurePrivateDirectory(path.dirname(path.dirname(socketPath)));
        await ensurePrivateDirectory(path.dirname(socketPath));
      }
      await server.start();
      await relay.start();
    };
    if (registration) await registration.start(start);
    else await start();
    if (registration) transport.send({ type: "profile_status", status: "online" });
  } catch (error) {
    try {
      await relay.stop();
      await server.stop();
      await registration?.stop();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError]);
    }
    if (error instanceof ProfileConflictError || error instanceof LiveSocketError) {
      if (profile?.name === "default" && error instanceof ProfileConflictError
        && error.nameOnly) {
        // Older extensions ignore this advisory and handle the status below.
        transport.send({ type: "profile_name_taken" });
      }
      transport.send({ type: "profile_status", status: "error", code: "PROFILE_CONFLICT" });
      return;
    }
    throw error;
  }
}

const entryPath = process.argv[1];
if (
  entryPath &&
  import.meta.url === pathToFileURL(await realpath(entryPath)).href
) {
  runBridge().catch((error: unknown) => {
    const message =
      error instanceof Error ? error.stack ?? error.message : String(error);
    process.stderr.write(`Bridge startup failed: ${message}\n`);
    process.exit(1);
  });
}
