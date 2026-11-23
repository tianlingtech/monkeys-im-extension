import fs from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

export interface CdpEndpointInfo {
  httpEndpoint: string;
  port: number;
  token: string;
  wsEndpoint: string;
}

export async function writeEndpointFile(
  endpointPath: string,
  endpoint: CdpEndpointInfo,
): Promise<void> {
  const suffix = randomBytes(8).toString("hex");
  const tempPath = path.join(
    path.dirname(endpointPath),
    `.${path.basename(endpointPath)}.${process.pid}.${suffix}.tmp`,
  );
  try {
    await fs.writeFile(tempPath, `${JSON.stringify(endpoint)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    await fs.rename(tempPath, endpointPath);
    await fs.chmod(endpointPath, 0o600);
  } catch (error) {
    try {
      await fs.unlink(tempPath);
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new AggregateError([error, cleanupError]);
      }
    }
    throw error;
  }
}

export async function removeEndpointFile(endpointPath: string): Promise<void> {
  try {
    await fs.unlink(endpointPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}
