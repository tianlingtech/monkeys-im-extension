import { expect, it } from "vitest";
import { redactJson } from "../src/observation/json-redaction.js";
import { parseMultipartRequestBody } from "../src/observation/multipart-body.js";
import { parseRequestBody } from "../src/observation/network-body.js";

it("keeps numeric token billing fields in JSON", () => {
  const text = '{"inputTokenPrice":1000,"cacheWrite1hInputTokenPrice":2.5e3,'
    + '"pricingOverrides":{"minPromptTokens": -1},"token":"fake-secret",'
    + '"otpToken":"123456","tokens":[1,2],"password":42}';
  expect(JSON.parse(redactJson(text).text)).toEqual({
    inputTokenPrice: 1000, cacheWrite1hInputTokenPrice: 2500,
    pricingOverrides: { minPromptTokens: -1 }, token: "[REDACTED]",
    otpToken: "[REDACTED]", tokens: "[REDACTED]", password: "[REDACTED]",
  });
});

it("reports no redaction when only numeric token fields exist", () => {
  expect(redactJson('{"inputTokenPrice":1000}'))
    .toEqual({ text: '{"inputTokenPrice":1000}', redacted: false });
});

it("keeps numeric token fields in form and multipart bodies", () => {
  const form = parseRequestBody({
    postData: "inputTokenPrice=1250&token=abc&api_key=7",
  }, "application/x-www-form-urlencoded", 1000);
  expect(form).toMatchObject({ text: "inputTokenPrice=1250&token=%5BREDACTED%5D"
    + "&api_key=%5BREDACTED%5D" });
  const boundary = "b";
  const part = (name: string, value: string) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  const body = part("cacheWriteInputTokenPrice", "1250") + part("token", "999x")
    + `--${boundary}--`;
  const parsed = parseMultipartRequestBody({ postData: body },
    `multipart/form-data; boundary=${boundary}`, 1000);
  expect(parsed.parts).toEqual([
    { kind: "field", name: "cacheWriteInputTokenPrice", value: "1250", truncated: false },
    { kind: "field", name: "token", value: "[REDACTED]", truncated: false },
  ]);
});
