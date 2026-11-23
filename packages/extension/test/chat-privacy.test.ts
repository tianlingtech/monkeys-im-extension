import { describe, expect, it } from "vitest";
import { safeChatText, safeToolOutput } from "../src/chat/privacy.js";

describe("chat credential redaction", () => {
  it("redacts structured credentials and session values without losing usage prices", () => {
    const result = safeToolOutput({
      password: "password-canary",
      nested: {
        authorization: "Bearer auth-canary",
        api_key: "key-canary",
        access_token: "token-canary",
        cookie: "cookie-canary",
        sessionId: "session-canary",
        inputTokenPrice: 12,
      },
    });
    const text = JSON.stringify(result);
    for (const secret of [
      "password-canary",
      "auth-canary",
      "key-canary",
      "token-canary",
      "cookie-canary",
      "session-canary",
    ])
      expect(text).not.toContain(secret);
    expect(result.nested).toMatchObject({ inputTokenPrice: 12 });
  });

  it.each(["API key", "Password", "Access token", "Session id"])(
    "redacts AX values for %s labels",
    (label) => {
      const output = safeToolOutput({
        content:
          `[ref_7] textbox "${label}" value="arbitrary-credential-canary"\n` +
          '[ref_8] textbox "Search" value="ordinary search"',
      });
      expect(JSON.stringify(output)).not.toContain("arbitrary-credential-canary");
      expect(JSON.stringify(output)).toContain("ordinary search");
    },
  );

  it("redacts credentials in mixed text, auth URLs and bearer strings", () => {
    const output = safeToolOutput({
      content:
        "password=plaintext-canary, " +
        "Bearer bearer-canary, mky_local_canary, mkm_mie_canary, sk-proj-secretcanary, " +
        "https://example.test/?access_token=query-canary&view=summary",
    });
    const text = JSON.stringify(output);
    for (const secret of [
      "plaintext-canary",
      "bearer-canary",
      "mky_local_canary",
      "mkm_mie_canary",
      "sk-proj-secretcanary",
      "query-canary",
    ])
      expect(text).not.toContain(secret);
    expect(text).toContain("view=summary");
  });

  it("scrubs the exact current credential from service failures", () => {
    expect(
      safeChatText("failed with opaque-canary-value", "opaque-canary-value"),
    ).not.toContain("opaque-canary-value");
  });
});
