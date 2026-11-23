import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { z } from "zod";
import type { CookiesListInputSchema } from "@mie/tool-defs/schemas";

import { ToolError } from "../errors.js";

const MAX_COOKIES = 200;
const HASH_CHARS = 12;

type CookiesListInput = z.infer<typeof CookiesListInputSchema>;

export async function cookiesList(
  input: CookiesListInput,
): Promise<Record<string, unknown>> {
  if (!chrome.cookies) {
    throw new ToolError("TOOL_ERROR",
      "Cookie access is unavailable; reload MIE 0.13.0+ to grant the cookies permission.");
  }
  const filter: chrome.cookies.GetAllDetails = {
    ...(input.url === undefined ? {} : { url: input.url }),
    ...(input.domain === undefined ? {} : { domain: input.domain.replace(/^\./, "") }),
    ...(input.name === undefined ? {} : { name: input.name }),
  };
  let cookies: chrome.cookies.Cookie[];
  try {
    cookies = await chrome.cookies.getAll(filter);
  } catch (error) {
    throw new ToolError("TOOL_ERROR", "Chrome refused the cookie query.", { cause: error });
  }
  return {
    cookies: cookies.slice(0, MAX_COOKIES).map(describe),
    total: cookies.length,
    truncated: cookies.length > MAX_COOKIES,
    valueRedacted: true,
  };
}

function describe(cookie: chrome.cookies.Cookie) {
  return {
    name: cookie.name, domain: cookie.domain, hostOnly: cookie.hostOnly,
    path: cookie.path,
    expires: cookie.session || cookie.expirationDate === undefined ? null
      : new Date(cookie.expirationDate * 1000).toISOString(),
    httpOnly: cookie.httpOnly, secure: cookie.secure, sameSite: cookie.sameSite,
    valueLength: cookie.value.length,
    valueSha256: bytesToHex(sha256(utf8ToBytes(cookie.value))).slice(0, HASH_CHARS),
  };
}
