import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import {
  ProfileDiscoveryRecordSchema, ProfileIdentitySchema, sameProfile,
  type ProfileConfig, type ProfileDiscoveryRecord,
} from "@mie/tool-defs/profiles";
import { getProfileRegistryDirectory } from "@mie/tool-defs/profile-paths";
import { SocketHelloFrameSchema } from "@mie/tool-defs/socket-protocol";
import { withSocketLockRetry } from "./socket.js";

export class ProfileConflictError extends Error {
  public constructor(public readonly nameOnly: boolean) {
    super("Profile name or identity is already in use.");
  }
}

export class ProfileRegistration {
  public readonly record: ProfileDiscoveryRecord;
  private readonly file: string;
  private readonly lock: string;
  private published = false;

  public constructor(
    profile: ProfileConfig, socketPath: string, cdpEndpointPath: string,
    private readonly root = getProfileRegistryDirectory(),
  ) {
    this.record = ProfileDiscoveryRecordSchema.parse({
      version: 1, profile: { ...profile, instanceId: randomUUID() },
      socketPath, cdpEndpointPath, pid: process.pid,
    });
    this.file = path.join(root, `${profile.id}.json`);
    this.lock = path.join(root, "registry.sock");
  }

  public async start(start: () => Promise<void>): Promise<void> {
    await ensurePrivateDirectory(this.root);
    await withSocketLockRetry(this.lock, async () => {
      await this.checkConflicts();
      await start();
      const temporary = `${this.file}.${this.record.profile.instanceId}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify(this.record), {
          mode: 0o600, flag: "wx",
        });
        await fs.rename(temporary, this.file);
        this.published = true;
      } catch (error) {
        await fs.unlink(temporary).catch((cleanup: NodeJS.ErrnoException) => {
          if (cleanup.code !== "ENOENT") throw new AggregateError([error, cleanup]);
        });
        throw error;
      }
    }, 200);
  }

  public async stop(): Promise<void> {
    if (!this.published) return;
    await withSocketLockRetry(this.lock, async () => {
      const record = await readProfileRecord(this.file);
      if (record && sameProfile(record.profile, this.record.profile)) {
        await fs.unlink(this.file);
      }
      this.published = false;
    }, 200);
  }

  private async checkConflicts(): Promise<void> {
    for (const entry of await fs.readdir(this.root)) {
      if (!entry.endsWith(".json")) continue;
      const record = await readProfileRecord(path.join(this.root, entry));
      if (!record || (record.profile.id !== this.record.profile.id
        && record.profile.name !== this.record.profile.name)) continue;
      const hello = await probeProfile(record.socketPath);
      if (!hello) {
        await fs.unlink(path.join(this.root, entry));
        continue;
      }
      if (!sameProfile(record.profile, hello)) {
        throw new Error("Profile discovery identity does not match its bridge.");
      }
      throw new ProfileConflictError(record.profile.id !== this.record.profile.id);
    }
  }
}

export async function ensurePrivateDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.()
    || (stat.mode & 0o777) !== 0o700) {
    throw new Error("Profile directory must be private and owned by this user.");
  }
}

async function readProfileRecord(file: string) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.uid !== process.getuid?.()
      || (stat.mode & 0o777) !== 0o600 || stat.size > 16_384) {
      throw new Error("Invalid profile discovery file.");
    }
    return ProfileDiscoveryRecordSchema.parse(JSON.parse(await fs.readFile(file, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function probeProfile(socketPath: string) {
  return await new Promise<ReturnType<typeof ProfileIdentitySchema.parse> | undefined>(
    (resolve, reject) => {
      const socket = net.createConnection(socketPath);
      let buffer = "";
      const finish = (error?: Error, value?: ReturnType<typeof ProfileIdentitySchema.parse>) => {
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error); else resolve(value);
      };
      const timer = setTimeout(() => finish(new Error("Profile probe timed out.")), 1000);
      socket.setEncoding("utf8");
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        if (buffer.length > 16_384) return finish(new Error("Profile hello is too large."));
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        try {
          const hello = SocketHelloFrameSchema.parse(JSON.parse(buffer.slice(0, end)));
          finish(undefined, ProfileIdentitySchema.parse(hello.profile));
        } catch { finish(new Error("Invalid profile hello.")); }
      });
      socket.once("error", (error: NodeJS.ErrnoException) => {
        finish(["ENOENT", "ECONNREFUSED"].includes(error.code ?? "") ? undefined : error);
      });
      socket.once("end", () => finish(new Error("Profile closed before hello.")));
    },
  );
}
