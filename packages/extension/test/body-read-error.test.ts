import { expect, it, vi } from "vitest";
import { BodyReadError, expiredBodyError, readBodyPart }
  from "../src/observation/body-read-error.js";
import { parseBody, parseRequestBody }
  from "../src/observation/network-body.js";
import { parseBinaryResponseBody }
  from "../src/observation/binary-response-body.js";

it("keeps exact text limits and distinguishes raw strings from output budgets", async () => {
  const body = "x".repeat(1024 * 1024);
  expect(parseBody({ body, base64Encoded: false }, 1)).toMatchObject({
    state: "available", text: "x", truncated: true,
  });
  const result = await readBodyPart(() => parseRequestBody(
    { postData: body + "x" }, "text/plain", 1,
  ));
  expect(result).toMatchObject({ state: "unavailable", reason: "too_large" });
  expect(JSON.stringify(result)).toContain("maxChars");
  expect(JSON.stringify(result)).not.toContain("xxxxxxxx");
});

it("preserves binary byte limits without confusing them with character budgets", async () => {
  const result = await readBodyPart(() => parseBinaryResponseBody({
    body: "x".repeat(1024 * 1024 + 1), base64Encoded: false,
  }, 0));
  expect(result).toMatchObject({ state: "unavailable", reason: "too_large",
    message: expect.stringContaining("1 MiB") });
  expect(JSON.stringify(result)).not.toContain("xxxxxxxx");
});

it("does not convert arbitrary exceptions into partial success", async () => {
  await expect(readBodyPart(() => { throw new Error("unexpected"); }))
    .rejects.toThrow("unexpected");
});

it("does not expose arbitrary CDP error text through partial result messages", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const result = await readBodyPart(() => {
    throw expiredBodyError(new Error("No resource with given identifier found PRIVATE"),
      "Response");
  });
  expect(result).toMatchObject({ state: "unavailable", reason: "expired" });
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
  expect(() => expiredBodyError(new Error("PRIVATE unknown CDP failure"), "Request"))
    .toThrow("Request body CDP read failed (unknown).");
  expect(JSON.stringify(warning.mock.calls)).not.toContain("PRIVATE");
  expect(warning).toHaveBeenCalledWith("Network body CDP read failed.", {
    method: "Network.getResponseBody", category: "no_resource",
  });
  warning.mockRestore();
});

it("retains the original cause internally for unavailable body diagnostics", () => {
  const cause = new Error("No post data available for the request");
  const error = expiredBodyError(cause, "Request");
  expect(error).toBeInstanceOf(BodyReadError);
  expect(error.cause).toBe(cause);
});

it("does not claim no post data proves an absent body or expose the raw failure", () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const error = expiredBodyError(new Error("No post data PRIVATE"), "Request");
    expect(error).toMatchObject({ reason: "expired" });
    expect(error.message).toContain("may have no body");
    expect(error.message).toContain("may no longer retain it");
    expect(error.message).toContain("includeRequestBody=false");
    expect(error.message).not.toContain("PRIVATE");
    expect(JSON.stringify(warning.mock.calls)).not.toContain("PRIVATE");
    expect(warning).toHaveBeenCalledWith("Network body CDP read failed.", {
      method: "Network.getRequestPostData", category: "no_post_data",
    });
  } finally { warning.mockRestore(); }
});
