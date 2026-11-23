import { expect, it } from "vitest";
import { redactUrl, redactTextUrls } from "../src/observation/url-redaction.js";
import { historyRecord } from "../src/observation/history-record.js";
import { parseHeaders } from "../src/observation/network-headers.js";
import { parseRequest, parseConsole } from "../src/observation/events.js";
import { NetworkActivity } from "../src/observation/network-activity.js";

it.each(["_vercel_jwt", "_vercel_jwe", "_VERCEL_JWT", "%5Fvercel%5Fjwe",
  "token", "access_token", "api_key", "password", "Authorization",
  "x-vercel-protection-bypass", "signature", "sessionid", "%ZZ",
  "X-Amz-Signature", "X-Goog-Signature", "oauth_signature"])(
  "removes query credentials before any clipping: %s", (name) => {
    const raw = `/next?q=a%20b&${name}=SYNTHETIC_SECRET&n=01&${name}=OTHER_SECRET#x`;
    const safe = redactUrl(raw);
    expect(safe).not.toContain("SYNTHETIC_SECRET");
    expect(safe).not.toContain("OTHER_SECRET");
    expect(safe).toBe(`/next?q=a%20b&${name}=[REDACTED]&n=01&${name}=[REDACTED]#x`);
  },
);

it.each(["https://fixture/path?q=a%2Fb&output_modalities=audio&n=01",
  "/path?q=a+b&empty=&flag#fragment", "https://fixture/path", "#x?q=normal"])(
  "preserves unrelated URL bytes: %s", (raw) => expect(redactUrl(raw)).toBe(raw),
);

it.each([{}, { source: "extra-info" as const, extraInfo: "available" as const }])(
  "redacts relative and absolute Location before the header budget: %j", (source) => {
    const result = parseHeaders({ Location: "/next?_vercel_jwe="
      + "PRIVATE".repeat(300) + "&q=audio", Referer:
      "https://fixture/?access_token=PRIVATE", ETag: "v1" }, source);
    expect(result.values.Location).toBe("/next?_vercel_jwe=[REDACTED]&q=audio");
    expect(result.values.Referer).toContain("access_token=[REDACTED]");
    expect(result.values.ETag).toBe("v1");
    expect(result.redacted).toBe(2);
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
  },
);

it("sanitizes cached request and console source URLs before clipping", () => {
  const url = "https://fixture/?_vercel_jwt=" + "PRIVATE".repeat(300) + "&q=audio";
  const { entry } = parseRequest({ requestId: "r", request: { method: "GET", url } });
  expect(entry.url).toBe("https://fixture/?_vercel_jwt=[REDACTED]&q=audio");
  const consoleEntry = parseConsole("Runtime.consoleAPICalled", {
    type: "log", args: [], stackTrace: { callFrames: [{ url }] },
  });
  expect(consoleEntry.url).toBe(entry.url);
  expect(JSON.stringify({ entry, consoleEntry })).not.toContain("PRIVATE");
});

it("redacts each Link URL while preserving link parameters and other links", () => {
  const result = parseHeaders({ Link:
    '<https://fixture/a?q=normal>; rel="prev", '
      + '<https://fixture/b?token=PRIVATE>; rel="next"' });
  expect(result.values.Link).toBe('<https://fixture/a?q=normal>; rel="prev", '
    + '<https://fixture/b?token=[REDACTED]>; rel="next"');
  expect(result.redacted).toBe(1);
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

it("redacts newline-separated header URLs without losing the next location", () => {
  const result = parseHeaders({ Location:
    "/a?token=PRIVATE_A\n/b?_vercel_jwe=PRIVATE_B&q=normal" });
  expect(result.values.Location)
    .toBe("/a?token=[REDACTED]\n/b?_vercel_jwe=[REDACTED]&q=normal");
  expect(JSON.stringify(result)).not.toContain("PRIVATE");
});

it("sanitizes pending network diagnostics and retains ordinary exclusions", () => {
  const activity = new NetworkActivity();
  activity.collect("Network.requestWillBeSent", { requestId: "r", request: {
    url: "https://fixture/pending?q=audio&_vercel_jwe=PRIVATE",
  } });
  const watch = activity.watch();
  expect(watch.pendingRequests().pendingRequests[0]!.url)
    .toBe("https://fixture/pending?q=audio&_vercel_jwe=[REDACTED]");
  expect(JSON.stringify(watch.pendingRequests())).not.toContain("PRIVATE");
  const excluded = activity.watch({ excludeUrlPatterns: ["q=audio"] });
  expect(excluded.snapshot().inflight).toBe(0);
  watch.dispose();
  excluded.dispose();
});

it("redacts automatic exception stack URLs before text clipping and history", () => {
  const url = "https://fixture/error.js?_vercel_jwt=" + "PRIVATE".repeat(1000);
  const text = `Error: synthetic\n    at boom (${url}:1:7)`;
  expect(redactTextUrls(text)).not.toContain("PRIVATE");
  for (const exception of [undefined, { type: "object", description: text }]) {
    const entry = parseConsole("Runtime.exceptionThrown", { exceptionDetails: {
      text, url, ...(exception ? { exception } : {}),
    } });
    expect(entry.text).toContain("_vercel_jwt=[REDACTED]");
    expect(JSON.stringify(entry)).not.toContain("PRIVATE");
    expect(JSON.stringify(historyRecord(crypto.randomUUID(), 1, "console", entry)))
      .not.toContain("PRIVATE");
  }
});

it.each(["x=(ok)", "callback=foo'bar"])(
  "does not stop stack URL redaction at legal query punctuation: %s", (query) => {
    const stack = `Error\n at boom (https://fixture/error.js?${query}&token=PRIVATE:1:7)`;
    const safe = redactTextUrls(stack);
    expect(safe).toContain("token=[REDACTED]");
    expect(safe).not.toContain("PRIVATE");
    expect(safe).toContain(query);
  },
);
