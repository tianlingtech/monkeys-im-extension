import { z } from "zod";
import { put } from "@vercel/blob/client";
import type { MonkeysApi } from "./api.js";
import { chatError } from "./privacy.js";
import { MAX_FILE_BYTES } from "./protocol.js";

const UPLOAD_CHUNK_BYTES = 1024 * 1024;
export const UploadedFileSchema = z.object({
  url: z
    .string()
    .max(4096)
    .refine((value) => {
      if (value.startsWith("/api/blob/") || value.startsWith("/api/files/local/"))
        return true;
      try {
        const url = new URL(value);
        return (
          url.protocol === "https:" &&
          !url.username &&
          !url.password &&
          url.hostname.endsWith(".public.blob.vercel-storage.com")
        );
      } catch {
        return false;
      }
    }),
  contentType: z.string().min(1).max(128),
  name: z.string().max(512).optional(),
});
export type UploadedFile = z.infer<typeof UploadedFileSchema>;
const ProbeSchema = z.discriminatedUnion("existing", [
  UploadedFileSchema.extend({ existing: z.literal(true) }),
  z.object({
    existing: z.literal(false),
    pathname: z.string().min(1).max(4096),
    contentType: z.string().min(1).max(128),
    reservationId: z.string().uuid(),
    encryptedTextUpload: z.boolean().optional(),
  }),
]);

function post(body: unknown, signal?: AbortSignal): RequestInit {
  return {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export async function uploadFile(
  api: MonkeysApi,
  file: File,
  signal: AbortSignal,
): Promise<UploadedFile> {
  if (file.size === 0 || file.size > MAX_FILE_BYTES) {
    throw new Error("文件不能为空, 单个文件不能超过 10 MB.");
  }
  const sha256 = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  const probe = await api.json(
    "/api/files/upload/probe",
    ProbeSchema,
    post({ sha256, filename: file.name, mime: file.type, size: file.size }, signal),
  );
  if (probe.existing) return { url: probe.url, contentType: probe.contentType };
  if (probe.encryptedTextUpload) {
    return await uploadText(api, file, probe.reservationId, sha256, signal);
  }
  let blob: { pathname: string };
  let clientToken: string | undefined;
  try {
    const token = await api.json(
      "/api/files/upload",
      z.object({
        clientToken: z.string().min(1).max(32_000),
      }),
      post(
        {
          type: "blob.generate-client-token",
          payload: {
            pathname: probe.pathname,
            multipart: false,
            clientPayload: JSON.stringify({
              mime: file.type,
              name: file.name,
              reservationId: probe.reservationId,
              size: file.size,
            }),
          },
        },
        signal,
      ),
    );
    clientToken = token.clientToken;
    blob = await put(probe.pathname, file, {
      access: "private",
      contentType: probe.contentType,
      token: clientToken,
      abortSignal: signal,
    });
  } catch (error) {
    try {
      await api.request("/api/files/upload/cancel", post({ pathname: probe.pathname }));
    } catch (cleanup) {
      console.error("Attachment reservation cleanup failed.", chatError(cleanup));
    }
    throw new Error(chatError(error, clientToken));
  }
  return await api.json(
    "/api/files/upload/complete",
    UploadedFileSchema,
    post({ pathname: blob.pathname }, signal),
  );
}

async function uploadText(
  api: MonkeysApi,
  file: File,
  reservationId: string,
  sha256: string,
  signal: AbortSignal,
): Promise<UploadedFile> {
  const query = new URLSearchParams({ reservationId, uploadId: crypto.randomUUID() });
  try {
    const count = Math.ceil(file.size / UPLOAD_CHUNK_BYTES);
    for (let index = 0; index < count; index += 1) {
      query.set("action", "chunk");
      query.set("index", String(index));
      await api.request(`/api/files/upload/text?${query}`, {
        method: "POST",
        signal,
        body: file.slice(index * UPLOAD_CHUNK_BYTES, (index + 1) * UPLOAD_CHUNK_BYTES),
      });
    }
    query.set("action", "complete");
    query.set("sha256", sha256);
    return await api.json(`/api/files/upload/text?${query}`, UploadedFileSchema, {
      method: "POST",
      signal,
    });
  } catch (error) {
    query.set("action", "cancel");
    try {
      await api.request(`/api/files/upload/text?${query}`, { method: "POST" });
    } catch (cleanup) {
      console.error("Encrypted attachment cleanup failed.", chatError(cleanup));
    }
    throw error;
  }
}
