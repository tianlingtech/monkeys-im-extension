import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { FileHandle } from "node:fs/promises";

const PROBE_TIMEOUT_MS = 500;

export interface SocketLock {
  readonly path: string;
  release(): Promise<void>;
}

interface LockSnapshot {
  readonly device: number;
  readonly inode: number;
  readonly pid: number;
}

export class SocketLockBusyError extends Error {
  public override readonly name = "SocketLockBusyError";
}

export class LiveSocketError extends Error {}

export async function ensureSecureSocketDirectory(
  socketPath: string,
): Promise<void> {
  const directory = path.dirname(socketPath);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700);
}

async function socketExists(socketPath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(socketPath);
    if (!stat.isSocket()) {
      throw new Error(`Socket path is occupied by a non-socket: ${socketPath}`);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function probeSocket(socketPath: string): Promise<boolean> {
  return await new Promise<boolean>((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
    socket.once("connect", () => finish(true));
    socket.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") {
        finish(false);
        return;
      }
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      }
    });
  });
}

export async function removeStaleSocket(socketPath: string): Promise<void> {
  if (!(await socketExists(socketPath))) {
    return;
  }
  if (await probeSocket(socketPath)) {
    throw new LiveSocketError(`Bridge socket is already owned by a live process: ${socketPath}`);
  }
  await fs.unlink(socketPath);
}

export async function secureSocket(socketPath: string): Promise<void> {
  await fs.chmod(socketPath, 0o600);
}

export async function removeOwnedSocket(socketPath: string): Promise<void> {
  try {
    const stat = await fs.lstat(socketPath);
    if (stat.isSocket()) {
      await fs.unlink(socketPath);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

export async function acquireSocketLock(socketPath: string): Promise<SocketLock> {
  const lockPath = path.join(path.dirname(socketPath), "bridge.lock");
  while (true) {
    try {
      const handle = await fs.open(lockPath, "wx", 0o600);
      return await initializeLock(handle, lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        throw error;
      }
      const snapshot = await readLockSnapshot(lockPath);
      if (!snapshot) {
        continue;
      }
      if (isProcessAlive(snapshot.pid)) {
        throw new SocketLockBusyError(
          `Bridge socket lock is held by process ${snapshot.pid}.`,
        );
      }
      if (!(await lockPathMatches(lockPath, snapshot))) {
        continue;
      }
      try {
        await fs.unlink(lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
    }
  }
}

export async function withSocketLockRetry<T>(
  socketPath: string,
  operation: () => Promise<T>,
  attempts = 20,
  delayMs = 25,
): Promise<T> {
  try {
    return await withSocketLock(socketPath, operation);
  } catch (error) {
    if (!(error instanceof SocketLockBusyError) || attempts <= 1) {
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return await withSocketLockRetry(
      socketPath,
      operation,
      attempts - 1,
      delayMs,
    );
  }
}

export async function withSocketLock<T>(
  socketPath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const lock = await acquireSocketLock(socketPath);
  const operationResult = await operation().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const releaseResult = await lock.release().then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!operationResult.ok && !releaseResult.ok) {
    throw new AggregateError(
      [operationResult.error, releaseResult.error],
      "Socket operation and lock release both failed.",
    );
  }
  if (!operationResult.ok) {
    throw operationResult.error;
  }
  if (!releaseResult.ok) {
    throw releaseResult.error;
  }
  return operationResult.value;
}

async function initializeLock(
  handle: FileHandle,
  lockPath: string,
): Promise<SocketLock> {
  try {
    await handle.writeFile(`${process.pid}\n`, "utf8");
  } catch (error) {
    try {
      await handle.close();
      await fs.unlink(lockPath);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Socket lock initialization and cleanup both failed.",
      );
    }
    throw error;
  }
  const stat = await handle.stat();
  const snapshot: LockSnapshot = {
    device: stat.dev,
    inode: stat.ino,
    pid: process.pid,
  };
  return {
    path: lockPath,
    release: async (): Promise<void> => {
      await handle.close();
      if (!(await lockPathMatches(lockPath, snapshot))) {
        throw new Error("Socket lock ownership changed before release.");
      }
      await fs.unlink(lockPath);
    },
  };
}

async function readLockSnapshot(
  lockPath: string,
): Promise<LockSnapshot | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(lockPath, "r");
    const stat = await handle.stat();
    const value = (await handle.readFile("utf8")).trim();
    const pid = Number(value);
    if (!Number.isSafeInteger(pid) || pid <= 0) {
      throw new SocketLockBusyError("Bridge socket lock is initializing.");
    }
    return { device: stat.dev, inode: stat.ino, pid };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  } finally {
    if (handle) {
      await handle.close();
    }
  }
}

async function lockPathMatches(
  lockPath: string,
  snapshot: LockSnapshot,
): Promise<boolean> {
  try {
    const stat = await fs.lstat(lockPath);
    return stat.dev === snapshot.device && stat.ino === snapshot.inode;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") {
      return false;
    }
    if (code === "EPERM") {
      return true;
    }
    throw error;
  }
}
