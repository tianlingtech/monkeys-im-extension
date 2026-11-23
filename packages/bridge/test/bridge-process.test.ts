import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { afterEach, describe, expect, it } from "vitest";

describe("bridge process watchdog", () => {
  let child: ChildProcess | undefined;
  let tempDirectory: string | undefined;

  afterEach(async () => {
    if (child?.exitCode === null) {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
    if (tempDirectory) {
      await fs.rm(tempDirectory, { recursive: true, force: true });
    }
  });

  it("exits even while Chrome-side stdin remains open", async () => {
    tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "mie-wd-"));
    const socketPath = path.join(tempDirectory, "bridge.sock");
    const entryUrl = new URL("../dist/index.js", import.meta.url).href;
    const script = [
      `const { runBridge } = await import(${JSON.stringify(entryUrl)});`,
      `await runBridge({ socketPath: ${JSON.stringify(socketPath)},`,
      "heartbeatTimeoutMs: 50 });",
    ].join("\n");
    child = spawn(
      process.execPath,
      ["--input-type=module", "-e", script],
      { stdio: ["pipe", "ignore", "pipe"] },
    );

    const [exitCode] = await waitForChildExit(child, 2_000);
    expect(exitCode).toBe(1);
    await expect(fs.access(socketPath)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")(
    "survives suspension with queued heartbeats, then detects a real timeout",
    async () => {
      tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "mie-wd-"));
      const socketPath = path.join(tempDirectory, "bridge.sock");
      const entryUrl = new URL("../dist/index.js", import.meta.url).href;
      const script = [
        `const { runBridge } = await import(${JSON.stringify(entryUrl)});`,
        `await runBridge({ socketPath: ${JSON.stringify(socketPath)},`,
        "heartbeatTimeoutMs: 1_000 });",
        "process.send('ready');",
      ].join("\n");
      child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        stdio: ["pipe", "ignore", "pipe", "ipc"],
      });
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      await once(child, "message");
      sendHeartbeat(child);
      await delay(100);
      expect(child.kill("SIGSTOP")).toBe(true);
      await delay(1_500);
      sendHeartbeat(child);
      expect(child.kill("SIGCONT")).toBe(true);
      await delay(400);

      expect(child.exitCode).toBeNull();
      expect(stderr).not.toContain("Extension heartbeat timed out.");
      await expect(fs.access(socketPath)).resolves.toBeUndefined();
      sendHeartbeat(child);
      const [exitCode] = await waitForChildExit(child, 2_000);
      expect(exitCode).toBe(1);
      expect(stderr).toContain("Extension heartbeat timed out.");
      await expect(fs.access(socketPath)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );
});

function sendHeartbeat(child: ChildProcess): void {
  const body = Buffer.from(JSON.stringify({ type: "heartbeat" }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  child.stdin?.write(Buffer.concat([header, body]));
}

async function waitForChildExit(
  child: ChildProcess,
  timeoutMs: number,
): Promise<[number | null, NodeJS.Signals | null]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("Bridge child did not exit."));
    }, timeoutMs);
  });
  try {
    return (await Promise.race([once(child, "exit"), timeout])) as [
      number | null,
      NodeJS.Signals | null,
    ];
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}
