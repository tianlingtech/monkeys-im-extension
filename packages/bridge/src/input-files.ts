import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

import {
  InputFileMetadataSchema, PreparedFileInputInputSchema, SetInputFilesInputSchema,
} from "@mie/tool-defs/schemas";

export class InputFilesError extends Error {
  public constructor(
    public readonly code: "TOOL_ERROR" | "TIMEOUT" | "NOT_SENT",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export async function prepareInputFiles(args: unknown, timeoutMs: number) {
  const input = SetInputFilesInputSchema.parse(args);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new InputFilesError(
      "TIMEOUT", "File preparation timed out before send.",
    )), timeoutMs);
  });
  try {
    const verifiedFiles = await Promise.race([
      Promise.all(input.files.map(fileMetadata)), timeout,
    ]);
    return PreparedFileInputInputSchema.parse({ ...input, verifiedFiles });
  } finally {
    clearTimeout(timer);
  }
}

async function fileMetadata(file: string) {
  if (!path.isAbsolute(file)) {
    throw new InputFilesError("TOOL_ERROR", "File path is not absolute on this OS.");
  }
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) {
      throw new InputFilesError("TOOL_ERROR", `Not a regular file: ${file}`);
    }
    await fs.access(file, constants.R_OK);
    return InputFileMetadataSchema.parse({
      name: path.basename(file), size: stat.size,
    });
  } catch (error) {
    if (error instanceof InputFilesError) throw error;
    throw new InputFilesError("TOOL_ERROR", `Input file is not readable: ${file}`, {
      cause: error,
    });
  }
}
