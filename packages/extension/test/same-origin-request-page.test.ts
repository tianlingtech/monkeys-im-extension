import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestInPage } from "../src/tools/same-origin-request-page.js";

const options = { expectedOrigin: "https://example.com", url: "/api",
  method: "GET", allowWrite: false, timeoutMs: 1000, maxBytes: 20 };
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("location", { origin: "https://example.com" });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it("checks the live origin before any network side effect", async () => {
  vi.stubGlobal("location", { origin: "https://other.test" });
  expect(await requestInPage(options)).toEqual({ error: "ORIGIN_MISMATCH" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("rejects credential URLs and unapproved writes inside the page", async () => {
  expect(await requestInPage({ ...options, url: "https://u:p@example.com/" }))
    .toEqual({ error: "ORIGIN_MISMATCH" });
  expect(await requestInPage({ ...options, method: "POST" }))
    .toEqual({ error: "WRITE_NOT_ALLOWED" });
  expect(fetchMock).not.toHaveBeenCalled();
});

it("uses same-origin credentials without exposing cookies", async () => {
  fetchMock.mockResolvedValue(new Response("ok", { headers: {
    "Content-Type": "text/plain", "Set-Cookie": "secret", "Authorization": "secret",
  } }));
  const result = await requestInPage(options);
  expect(result).toMatchObject({ status: 200, body: "ok", truncated: false,
    headers: { "content-type": "text/plain" } });
  expect(JSON.stringify(result)).not.toContain("secret");
  expect(fetchMock).toHaveBeenCalledWith("https://example.com/api",
    expect.objectContaining({ credentials: "same-origin", mode: "same-origin",
      redirect: "manual", cache: "no-store" }));
});

it("bounds bytes, cancels large streams and omits binary bodies", async () => {
  const cancel = vi.fn();
  fetchMock.mockResolvedValue(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("x".repeat(100)));
    },
    cancel,
  }), { headers: { "Content-Type": "text/plain" } }));
  expect(await requestInPage(options)).toMatchObject({ body: "x".repeat(20),
    bytesRead: 20, truncated: true });
  expect(cancel).toHaveBeenCalled();
  fetchMock.mockResolvedValue(new Response("binary", {
    headers: { "Content-Type": "image/png" },
  }));
  expect(await requestInPage(options)).toMatchObject({ body: "", bytesRead: 0,
    bodyOmitted: "unsupported-content-type" });
});

it("aborts a stalled request and never retries a failed write", async () => {
  fetchMock.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  expect(await requestInPage({ ...options, timeoutMs: 5 }))
    .toEqual({ error: "REQUEST_TIMEOUT" });
  fetchMock.mockRejectedValue(new Error("secret transport detail"));
  expect(await requestInPage({ ...options, method: "POST", allowWrite: true }))
    .toEqual({ error: "REQUEST_FAILED" });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("returns at the byte cap without waiting for a stalled EOF", async () => {
  const cancel = vi.fn();
  fetchMock.mockResolvedValue(new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode("abcd")); },
    cancel,
  }), { headers: { "Content-Type": "text/plain" } }));
  expect(await requestInPage({ ...options, maxBytes: 4, timeoutMs: 20 }))
    .toMatchObject({ body: "abcd", bytesRead: 4, truncated: true });
  expect(cancel).toHaveBeenCalledOnce();
});

it("reports an opaque redirect without following or exposing hidden details", async () => {
  fetchMock.mockResolvedValue({ type: "opaqueredirect", status: 0 });
  expect(await requestInPage(options)).toEqual({ code: "REDIRECT_NOT_FOLLOWED",
    status: null, location: null, redirectFollowed: false });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("reads binary bytes only when explicitly selected, including empty bodies", async () => {
  const bytes = Uint8Array.from([0, 255, 137, 80, 78, 71, 13, 10]);
  fetchMock.mockResolvedValue(new Response(bytes, {
    headers: { "content-type": "application/octet-stream" },
  }));
  const result = await requestInPage({ ...options, responseBodyFormat: "binary" });
  expect(result).toMatchObject({ responseBodyFormat: "binary", bytesRead: 8,
    truncated: false, encoded: Buffer.from(bytes).toString("base64") });
  expect(result).not.toHaveProperty("body");
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  expect(await requestInPage({ ...options, responseBodyFormat: "binary" }))
    .toMatchObject({ bytesRead: 0, truncated: false, encoded: "", status: 204 });
});

it("cancels binary streams at the exact cap without waiting for EOF", async () => {
  const cancel = vi.fn();
  fetchMock.mockResolvedValue(new Response(new ReadableStream({
    start(controller) { controller.enqueue(Uint8Array.from([0, 255, 137, 80])); },
    cancel,
  })));
  expect(await requestInPage({ ...options, responseBodyFormat: "binary", maxBytes: 4 }))
    .toMatchObject({ encoded: "AP+JUA==", bytesRead: 4, truncated: true });
  expect(cancel).toHaveBeenCalledOnce();
});
