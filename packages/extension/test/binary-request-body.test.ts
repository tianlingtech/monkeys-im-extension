import { expect, it } from "vitest";

import {
  limitBinaryRequestBody, parseBinaryRequestBody,
} from "../src/observation/binary-request-body.js";

it("preserves every byte without claiming complete wire data", () => {
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const body = parseBinaryRequestBody({
    postData: bytes.toString("base64"), base64Encoded: true,
  }, 50000);
  expect(Buffer.from(body.data, "base64")).toEqual(bytes);
  expect(body).toEqual({ state: "available", format: "base64",
    data: bytes.toString("base64"), byteLength: 256, returnedBytes: 256,
    truncated: false, redacted: false, source: "Network.getRequestPostData",
    encodingSource: "base64", completeness: "unknown" });
});

it.each([false, undefined])(
  "encodes returned Unicode strings as UTF-8 when the encoding flag is %s",
  (base64Encoded) => {
    const value = "\uFEFF中文\u0000😀a\r\n";
    const body = parseBinaryRequestBody({ postData: value, base64Encoded }, 50000);
    expect(body.data).toBe(Buffer.from(value).toString("base64"));
    expect(body.byteLength).toBe(Buffer.byteLength(value));
    expect(body.returnedBytes).toBe(Buffer.byteLength(value));
    const encodingSource = base64Encoded === undefined ? "legacy-utf8" : "utf8";
    expect(body.encodingSource).toBe(encodingSource);
    expect(body.completeness).toBe("unknown");
  },
);

it.each([true, false, undefined])("preserves an empty result with flag %s", (flag) => {
  const body = parseBinaryRequestBody({ postData: "", base64Encoded: flag }, 0);
  expect(body).toMatchObject({ data: "", byteLength: 0,
    returnedBytes: 0, truncated: false });
});

it.each(["Zg", "Zg=", "Zg===", "Zg==\n", " Zg==", "-w==", "_w==", "Zg==$",
  "Zm9v=", "====", "Zh==", "Zm9=", "\u0000", "中文"])(
  "rejects noncanonical Base64 %j rather than silently changing the payload",
  (postData) => {
    expect(() => parseBinaryRequestBody({ postData, base64Encoded: true }, 50000))
      .toThrow("Request body is not valid Base64 data.");
  },
);

it.each(["\uD800", "\uDC00", "a\uD800x", "a\uDC00x"])(
  "rejects unpaired Unicode surrogate %j instead of substituting bytes", (postData) => {
    expect(() => parseBinaryRequestBody({ postData, base64Encoded: false }, 50000))
      .toThrow("Request body is not valid Unicode text.");
  },
);

it.each([null, {}, { postData: 1 }, { postData: "x", base64Encoded: "true" },
  { postData: "x", base64Encoded: null }])("rejects malformed data %j", (raw) => {
  expect(() => parseBinaryRequestBody(raw, 50000))
    .toThrow("Chrome returned invalid request post data.");
});

it.each([true, false, undefined])("rejects oversized raw data (%s)", (flag) => {
  expect(() => parseBinaryRequestBody({
    postData: "A".repeat(1024 * 1024 + 1), base64Encoded: flag,
  }, 50000)).toThrow("Request body exceeds the read limit.");
});

it("encodes multi-chunk Unicode at the exact input limit", () => {
  const postData = "中".repeat(1024 * 1024);
  const body = parseBinaryRequestBody({ postData, base64Encoded: false }, 50000);
  expect(body.byteLength).toBe(3 * 1024 * 1024);
  expect(body.returnedBytes).toBe(37500);
  expect(Buffer.from(body.data, "base64"))
    .toEqual(Buffer.from(postData).subarray(0, 37500));
  expect(body.truncated).toBe(true);
});

it("accepts canonical Base64 at the exact raw-character limit", () => {
  const body = parseBinaryRequestBody({
    postData: "A".repeat(1024 * 1024), base64Encoded: true,
  }, 50000);
  expect(body.byteLength).toBe(786432);
  expect(body.returnedBytes).toBe(37500);
  expect(Buffer.from(body.data, "base64")).toEqual(Buffer.alloc(37500));
  expect(body.truncated).toBe(true);
});

it("retains valid Base64 and byte counts under every small character budget", () => {
  for (let count = 0; count <= 8; count++) {
    const bytes = Buffer.from(Array.from({ length: count }, (_, index) => index + 250));
    const postData = bytes.toString("base64");
    for (let limit = 0; limit <= postData.length + 1; limit++) {
      const body = parseBinaryRequestBody({ postData, base64Encoded: true }, limit);
      const returned = Buffer.from(body.data, "base64");
      expect(body.data.length).toBeLessThanOrEqual(limit);
      expect(returned.toString("base64")).toBe(body.data);
      expect(returned).toEqual(bytes.subarray(0, returned.length));
      expect(body.byteLength).toBe(bytes.length);
      expect(body.returnedBytes).toBe(returned.length);
      expect(body.truncated).toBe(returned.length < bytes.length);
    }
  }
});

it("retains original byte length when repeatedly trimming output", () => {
  const body = parseBinaryRequestBody({ postData: "ABCDEFGHIJ" }, 12);
  const trimmed = limitBinaryRequestBody(body, 7);
  expect(trimmed).toMatchObject({ data: "QUJD", byteLength: 10,
    returnedBytes: 3, truncated: true });
  expect(limitBinaryRequestBody(trimmed, 50000)).toEqual(trimmed);
  expect(body.returnedBytes).toBe(9);
});

it.each([-1, 1.5, NaN, Infinity])("rejects an invalid body budget %s", (limit) => {
  expect(() => parseBinaryRequestBody({ postData: "a" }, limit))
    .toThrow("Binary body character limit is invalid.");
});

it("returns raw opted-in bytes unchanged and marks them as unredacted", () => {
  const postData = Buffer.from("token=fake-secret\u0000").toString("base64");
  const body = parseBinaryRequestBody({ postData, base64Encoded: true }, 50000);
  expect(body.data).toBe(postData);
  expect(body.redacted).toBe(false);
});
