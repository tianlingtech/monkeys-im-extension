import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  MAX_PASSWORD_BYTES, PASSWORD_ERROR_MESSAGES, PasswordGrantsSchema,
  PreparedPasswordInputSchema, SetPasswordFromFileInputSchema,
} from "@mie/tool-defs/schemas";

const MAX_GRANT_BYTES = 64 * 1024;

export class PasswordSourceError extends Error {
  public readonly code = "INVALID_SECRET_SOURCE";

  public constructor() {
    super(PASSWORD_ERROR_MESSAGES.INVALID_SECRET_SOURCE);
  }
}

export function passwordGrantsPath(): string {
  return path.join(os.homedir(), ".config", "mie", "password-grants.json");
}

export async function preparePasswordInput(
  args: unknown, grantPath: string, signal: AbortSignal,
) {
  try {
    const input = SetPasswordFromFileInputSchema.parse(args);
    const grantText = await readPrivateFile(grantPath, MAX_GRANT_BYTES, signal);
    const { grants } = PasswordGrantsSchema.parse(JSON.parse(grantText));
    const allowed = grants.some((grant) => grant.filePath === input.filePath
      && (grant.profile ?? "default") === (input.profile ?? "default")
      && grant.expectedOrigin === input.expectedOrigin
      && grant.expectedPathname === input.expectedPathname);
    if (!allowed) throw new PasswordSourceError();
    const secret = await readPrivateFile(input.filePath, MAX_PASSWORD_BYTES, signal);
    signal.throwIfAborted();
    return PreparedPasswordInputSchema.parse({
      tabId: input.tabId, backendNodeId: input.backendNodeId,
      expectedOrigin: input.expectedOrigin, expectedPathname: input.expectedPathname,
      secret,
    });
  } catch {
    throw new PasswordSourceError();
  }
}

async function readPrivateFile(file: string, limit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!path.isAbsolute(file) || await fs.realpath(file) !== file) {
    throw new PasswordSourceError();
  }
  await verifyParentDirectories(file);
  const handle = await fs.open(file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const buffer = Buffer.alloc(limit + 1);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.uid !== process.getuid?.()
      || (before.mode & 0o7777) !== 0o600 || before.size < 1 || before.size > limit) {
      throw new PasswordSourceError();
    }
    const current = await fs.lstat(file);
    if (await fs.realpath(file) !== file || !current.isFile()
      || current.dev !== before.dev || current.ino !== before.ino) {
      throw new PasswordSourceError();
    }
    let size = 0;
    while (size < buffer.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    const after = await handle.stat();
    signal.throwIfAborted();
    if (size !== before.size || after.size !== before.size
      || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new PasswordSourceError();
    }
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(buffer.subarray(0, size));
  } finally {
    buffer.fill(0);
    await handle.close();
  }
}

async function verifyParentDirectories(file: string): Promise<void> {
  const uid = process.getuid?.();
  if (uid === undefined) throw new PasswordSourceError();
  let directory = path.dirname(file);
  while (true) {
    const stat = await fs.lstat(directory);
    const owned = stat.uid === uid || stat.uid === 0;
    const writable = (stat.mode & 0o022) !== 0;
    const sticky = (stat.mode & 0o1000) !== 0;
    if (!stat.isDirectory() || !owned || (writable && !sticky)) {
      throw new PasswordSourceError();
    }
    const parent = path.dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}
