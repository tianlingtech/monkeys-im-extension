import { describe, expect, it } from "vitest";

import {
  parseMultipartRequestBody,
} from "../src/observation/multipart-body.js";

const BOUNDARY = "----MieBoundary_123";
const CONTENT_TYPE = `multipart/form-data; boundary=${BOUNDARY}`;

function part(name: string, value: string, extra = ""): string {
  return `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"${extra}`
    + `\r\n\r\n${value}\r\n`;
}

function body(parts: string[]): string {
  return parts.join("") + `--${BOUNDARY}--\r\n`;
}

function parse(text: string, maxChars = 50_000) {
  return parseMultipartRequestBody({ postData: text }, CONTENT_TYPE, maxChars);
}

describe("multipart field view", () => {
  it("retains repeated fields, order, empty names and values, and Unicode", () => {
    const result = parse(body([
      part("same", "first"), part("same", "中文\r\nsecond"), part("", ""),
    ]));
    expect(result).toEqual({
      state: "available", source: "Network.getRequestPostData", format: "multipart",
      parts: [
        { kind: "field", name: "same", value: "first", truncated: false },
        { kind: "field", name: "same", value: "中文\r\nsecond", truncated: false },
        { kind: "field", name: "", value: "", truncated: false },
      ],
      omittedParts: 0, partial: true, filesOmitted: false,
      truncated: false, redacted: false,
    });
  });

  it("accepts quoted boundaries, encoded metadata, and optional terminal CRLF", () => {
    const text = body([part("say%22hi", "hello")]).replace(/\r\n$/, "");
    expect(parseMultipartRequestBody({ postData: text },
      `Multipart/Form-Data; BOUNDARY="${BOUNDARY}"`, 100).parts)
      .toEqual([{ kind: "field", name: "say%22hi", value: "hello", truncated: false }]);
  });

  it("preserves native FormData literal backslashes in names and filenames", async () => {
    const form = new FormData();
    form.append("namespace\\name", "value");
    form.append("trailing\\", "last");
    form.append("two\\\\slashes", "double");
    form.append("file", new Blob(["PRIVATE_FILE"]), "folder\\name.bin");
    const request = new Request("http://localhost/", { method: "POST", body: form });
    const result = parseMultipartRequestBody({ postData: await request.text() },
      request.headers.get("Content-Type")!, 50_000);
    expect(result.parts[0]).toMatchObject({ name: "namespace\\name", value: "value" });
    expect(result.parts[1]).toMatchObject({ name: "trailing\\", value: "last" });
    expect(result.parts[2]).toMatchObject({ name: "two\\\\slashes", value: "double" });
    expect(result.parts[3]).toMatchObject({ filename: "folder\\name.bin", omitted: true });
    expect(JSON.stringify(result)).not.toContain("PRIVATE_FILE");
  });

  it("preserves native FormData Unicode line separators in metadata", async () => {
    const form = new FormData();
    form.append("name\u2028value", "value");
    form.append("file", new Blob(["PRIVATE_FILE"]), "name\u2029file.bin");
    const request = new Request("http://localhost/", { method: "POST", body: form });
    const result = parseMultipartRequestBody({ postData: await request.text() },
      request.headers.get("Content-Type")!, 50_000);
    expect(result.parts[0]).toMatchObject({ name: "name\u2028value" });
    expect(result.parts[1]).toMatchObject({ filename: "name\u2029file.bin", omitted: true });
  });

  it("retains MIME quoted-pair handling only for Content-Type parameters", () => {
    expect(parseMultipartRequestBody({ postData: body([part("plain", "ok")]) },
      `multipart/form-data; boundary="\\${BOUNDARY}"`, 100).parts[0])
      .toMatchObject({ name: "plain", value: "ok" });
    expect(() => parse(body([part('say\\"hi', "value")])))
      .toThrow(/malformed header parameters/);
  });

  it("treats only complete boundary lines as separators", () => {
    const value = `inline --${BOUNDARY}\r\n--${BOUNDARY}-suffix`
      + `\r\n--${BOUNDARY}--not-end\r\nend`;
    expect(parse(body([part("message", value)])).parts[0])
      .toMatchObject({ value, truncated: false });
  });

  it("allows a legal space-containing quoted boundary and empty multipart", () => {
    expect(parseMultipartRequestBody({ postData: "--with space--\r\n" },
      'multipart/form-data; boundary="with space"', 10))
      .toMatchObject({ parts: [], partial: true, filesOmitted: false });
  });

  it("keeps file metadata in order and never returns present or omitted payload", () => {
    const result = parse(body([
      part("before", "ok"),
      part("upload", "PRIVATE_FILE_PAYLOAD", '; filename="file.bin"'
        + "\r\nContent-Type: application/octet-stream"),
      part("upload", "", '; filename=""'), part("after", "still here"),
    ]));
    expect(result.parts).toEqual([
      { kind: "field", name: "before", value: "ok", truncated: false },
      { kind: "file", name: "upload", filename: "file.bin",
        mimeType: "application/octet-stream", omitted: true },
      { kind: "file", name: "upload", filename: "", omitted: true },
      { kind: "field", name: "after", value: "still here", truncated: false },
    ]);
    expect(result.filesOmitted).toBe(true);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_FILE_PAYLOAD");
  });

  it("skips binary file payload while validating UTF-8 ordinary fields", () => {
    const chunks = [
      Buffer.from(part("plain", "中文")),
      Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; `
        + 'name="upload"; filename="b.bin"\r\n\r\n'),
      Buffer.from([0xff, 0x00, 0x80]),
      Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ];
    const result = parseMultipartRequestBody({
      postData: Buffer.concat(chunks).toString("base64"), base64Encoded: true,
    }, CONTENT_TYPE, 100);
    expect(result.parts[0]).toMatchObject({ value: "中文" });
    expect(result.parts[1]).toEqual({
      kind: "file", name: "upload", filename: "b.bin", omitted: true,
    });
    expect(JSON.stringify(result)).not.toContain("�");
  });

  it("redacts sensitive names, embedded JSON and credentials before truncating", () => {
    const result = parse(body([
      part("password", "private-password"),
      part("TOKEN", "private-token"),
      part("json", '{"n":9007199254740993,"api_key":"private-json"}'),
      part("other", "Bearer private-bearer and Basic cHJpdmF0ZQ=="),
    ]));
    const serialized = JSON.stringify(result);
    expect(result.redacted).toBe(true);
    expect(serialized).not.toMatch(/private-|cHJpdmF0ZQ/);
    expect(serialized).toContain("9007199254740993");
    expect(serialized).toContain("[REDACTED]");
    expect(parse(body([part("token", "private-secret")]), 3).parts[0])
      .toMatchObject({ value: "[RE", truncated: true });
  });

  it("shares value budget across fields without truncating metadata or hiding files", () => {
    const result = parse(body([
      part("first", "abc"), part("second", "def"),
      part("file", "omitted", '; filename="f.txt"'), part("empty", ""),
    ]), 4);
    expect(result.parts).toEqual([
      { kind: "field", name: "first", value: "abc", truncated: false },
      { kind: "field", name: "second", value: "d", truncated: true },
      { kind: "file", name: "file", filename: "f.txt", omitted: true },
      { kind: "field", name: "empty", value: "", truncated: false },
    ]);
    expect(result.truncated).toBe(true);
    expect(parse(body([part("plain", "x")]), 0).parts[0])
      .toMatchObject({ value: "", truncated: true });
  });

  it("accepts explicit UTF-8 text fields", () => {
    expect(parse(body([part("plain", "中文",
      '\r\nContent-Type: text/plain; charset="UTF-8"')])).parts[0])
      .toMatchObject({ value: "中文" });
  });

  it("preserves a leading Unicode BOM in ordinary field values", () => {
    expect(parse(body([part("message", "\uFEFFcontent")])).parts[0])
      .toMatchObject({ value: "\uFEFFcontent" });
  });

  it("redacts encoded credential names and sensitive file metadata", () => {
    const result = parse(body([
      part("%74oken", "private"),
      part("pass%22word", "private"),
      part("api_key", "", '; filename="private.txt"'),
      part("file", "", '; filename="Bearer private"'),
    ]));
    expect(JSON.stringify(result)).not.toContain("private");
    expect(result.parts[0]).toMatchObject({ name: "%74oken", value: "[REDACTED]" });
    expect(result.parts[2]).toMatchObject({ filename: "[REDACTED]" });
    expect(result.redacted).toBe(true);
  });
});

describe("multipart failures", () => {
  it.each([
    "multipart/form-data", "multipart/mixed; boundary=x",
    'multipart/form-data; boundary="x "', `multipart/form-data; boundary=${"x".repeat(71)}`,
    'multipart/form-data; boundary="x\r\ny"', "multipart/form-data; boundary=x; boundary=y",
    "multipart/form-data; boundary=x; unsupported=y", "multipart/form-data; boundary=",
    'multipart/form-data; boundary="unterminated', "multipart/form-data; boundary=x;",
  ])("rejects missing, unsupported, or malformed Content-Type %s", (contentType) => {
    expect(() => parseMultipartRequestBody({ postData: "--x--" }, contentType, 100))
      .toThrow(/Multipart request body/);
  });

  it.each([
    "", "preamble\r\n--x--", `--${BOUNDARY}\n`,
    part("a", "missing close"), body([part("a", "x")]) + "epilogue",
    `--${BOUNDARY}\r\nmissing-headers\r\n--${BOUNDARY}--\r\n`,
  ])("rejects incomplete or unsupported multipart framing", (text) => {
    expect(() => parse(text)).toThrow(/Multipart request body/);
  });

  it.each([
    'Content-Disposition: attachment; name="x"',
    'Content-Disposition: form-data; filename="x"',
    'Content-Disposition: form-data; name="x"; name="y"',
    'Content-Disposition: form-data; name="x"; filename*=UTF-8\'\'file',
    'Content-Disposition: form-data; name="x"\r\nContent-Disposition: form-data; name="y"',
    'Content-Disposition: form-data; name="x"\r\n folded=yes',
    'Content-Disposition: form-data; name="x"\r\nContent-Transfer-Encoding: base64',
    'Content-Disposition: form-data; name="x"\r\nContent-Type: text/plain; charset=ISO-8859-1',
    'Content-Disposition: form-data; name="x"\r\nContent-Type: application/octet-stream',
    'Content-Disposition: form-data; name="x\\\x01y"',
  ])("rejects malformed or unsupported part headers", (headers) => {
    expect(() => parse(`--${BOUNDARY}\r\n${headers}\r\n\r\nx\r\n`
      + `--${BOUNDARY}--\r\n`)).toThrow(/Multipart request body/);
  });

  it("enforces part, raw body, header, metadata, and output budget limits", () => {
    expect(() => parse(body(Array.from({ length: 129 }, () => part("a", "")))))
      .toThrow(/part count limit/);
    expect(() => parse("x".repeat(1024 * 1024 + 1))).toThrow(/read limit/);
    expect(() => parse(body([part("x".repeat(1025), "")]))).toThrow(/part metadata/);
    expect(() => parse(body([part("x", "", `; filename="${"x".repeat(9000)}"`)])))
      .toThrow(/oversized part headers/);
    expect(() => parse(body([]), -1)).toThrow(/output budget/);
    expect(() => parse(body([]), 1.5)).toThrow(/output budget/);
  });

  it.each([{}, { postData: 123 }, { postData: "", base64Encoded: "true" },
    { postData: "@@==", base64Encoded: true },
    { postData: "YR==", base64Encoded: true },
    { postData: "YQ", base64Encoded: true },
    { postData: "\ud800" },
  ])("rejects invalid CDP values without exposing payload", (raw) => {
    expect(() => parseMultipartRequestBody(raw, CONTENT_TYPE, 100))
      .toThrow(/invalid request post data|Request body is not valid/);
  });

  it("rejects invalid UTF-8 fields without exposing decoded or raw content", () => {
    const bytes = Buffer.concat([
      Buffer.from(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="x"\r\n\r\n`),
      Buffer.from([0xff]), Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
    ]);
    expect(() => parseMultipartRequestBody({
      postData: bytes.toString("base64"), base64Encoded: true,
    }, CONTENT_TYPE, 100)).toThrow("Multipart field or header is not valid UTF-8.");
  });
});
