import { z } from "zod";
import { ProfileNameSchema } from "./profiles.js";

const TabInput = z.object({
  profile: ProfileNameSchema.optional(),
  tabId: z.number().int().positive(),
});
const ElementInput = TabInput.extend({
  frameId: z.string().min(1).max(256).optional(),
  backendNodeId: z.number().int().positive(),
}).strict();

export const HoverInputSchema = ElementInput;
export const InspectElementInputSchema = ElementInput;
export const SetViewportInputSchema = TabInput.extend({
  width: z.number().int().min(1).max(7680).optional(),
  height: z.number().int().min(1).max(4320).optional(),
  deviceScaleFactor: z.number().min(0.5).max(4).optional(),
  mobile: z.boolean().optional(),
  reset: z.boolean().optional(),
  colorScheme: z.enum(["light", "dark", "no-preference"]).optional(),
}).strict().superRefine((value, ctx) => {
  const fields = ["width", "height", "deviceScaleFactor", "mobile", "colorScheme"] as const;
  if (value.reset === true && fields.some((key) => value[key] !== undefined)) {
    ctx.addIssue({ code: "custom", message: "Reset cannot include metrics." });
  }
  if (!value.reset && (value.width === undefined || value.height === undefined)
    && !(value.colorScheme !== undefined && value.width === undefined
      && value.height === undefined && value.mobile === undefined
      && value.deviceScaleFactor === undefined)) {
    ctx.addIssue({ code: "custom",
      message: "Provide width and height, or reset=true." });
  }
});

export const WAIT_FOR_MAX_TIMEOUT_MS = 300_000;
export const WaitForInputSchema = TabInput.extend({
  frameId: z.string().min(1).max(256).optional(),
  backendNodeId: z.number().int().positive().optional(),
  selector: z.string().min(1).max(1000).optional(),
  query: z.string().min(1).max(200).optional(),
  role: z.string().trim().min(1).max(100).optional(),
  name: z.string().min(1).max(200).optional(),
  exact: z.boolean().optional(),
  idleMs: z.number().int().min(100).max(5000).optional(),
  excludeResourceTypes: z.array(z.enum([
    "Document", "Stylesheet", "Image", "Media", "Font", "Script", "TextTrack",
    "XHR", "Fetch", "Prefetch", "EventSource", "WebSocket", "Manifest",
    "SignedExchange", "Ping", "CSPViolationReport", "Preflight", "Other",
  ])).max(20).optional(),
  excludeUrlPatterns: z.array(z.string().min(1).max(1000)).max(20).optional(),
  state: z.enum(["attached", "detached", "visible", "hidden", "enabled",
    "disabled", "text", "value", "url", "network_idle"]),
  expected: z.string().max(4000).optional(),
  match: z.enum(["equals", "contains"]).optional(),
  timeoutMs: z.number().int().min(0).max(WAIT_FOR_MAX_TIMEOUT_MS),
}).strict().superRefine((value, ctx) => {
  const targetCount = Number(value.backendNodeId !== undefined)
    + Number(value.selector !== undefined)
    + Number(value.query !== undefined || value.role !== undefined
      || value.name !== undefined);
  if (["url", "network_idle"].includes(value.state)
    ? targetCount !== 0 || value.frameId !== undefined
    : targetCount !== 1) {
    ctx.addIssue({ code: "custom", message:
      "Element waits require one ref or CSS selector; URL waits use neither." });
  }
  if ([value.idleMs, value.excludeResourceTypes, value.excludeUrlPatterns]
    .some((field) => field !== undefined) && value.state !== "network_idle") {
    ctx.addIssue({ code: "custom", message:
      "Network idle options require network_idle." });
  }
  if (value.exact !== undefined && value.name === undefined) {
    ctx.addIssue({ code: "custom", message: "exact requires name." });
  }
  const textual = ["text", "value", "url"].includes(value.state);
  if (textual ? value.expected === undefined
    : value.expected !== undefined || value.match !== undefined) {
    ctx.addIssue({ code: "custom", message:
      "Text/value/URL require expected; other states reject matching fields." });
  }
});

export const OriginSchema = z.url().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && value === url.origin;
}, "Use an exact HTTP(S) origin without path or credentials.");
export const RequestInputSchema = TabInput.extend({
  expectedOrigin: OriginSchema,
  url: z.string().min(1).max(8192),
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"])
    .default("GET"),
  allowWrite: z.boolean().default(false),
  body: z.string().max(65_536).optional(),
  contentType: z.enum(["application/json", "application/x-www-form-urlencoded",
    "text/plain"]).optional(),
  timeoutMs: z.number().int().min(1).max(15_000).default(10_000),
  maxBytes: z.number().int().min(1).max(64 * 1024 * 1024).default(20_000),
  responseBodyFormat: z.enum(["text", "binary", "hashOnly"]).optional(),
  prefixBytes: z.number().int().min(0).max(256).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.responseBodyFormat !== "hashOnly" && value.maxBytes > 50_000) {
    ctx.addIssue({ code: "custom", message:
      "maxBytes above 50000 requires hashOnly response." });
  }
  if (value.prefixBytes !== undefined && value.responseBodyFormat !== "binary") {
    ctx.addIssue({ code: "custom", message: "prefixBytes requires binary response." });
  }
  const read = ["GET", "HEAD"].includes(value.method);
  if (read ? value.body !== undefined || value.contentType !== undefined
    : !value.allowWrite) {
    ctx.addIssue({ code: "custom", message:
      "GET/HEAD reject body; writes require allowWrite=true." });
  }
  if (value.body !== undefined && value.contentType === undefined) {
    ctx.addIssue({ code: "custom", message: "Body requires contentType." });
  }
  try {
    const url = new URL(value.url, value.expectedOrigin);
    if (url.origin !== value.expectedOrigin || url.username || url.password) {
      ctx.addIssue({ code: "custom", message: "Request URL must be same-origin." });
    }
  } catch {
    ctx.addIssue({ code: "custom", message: "Invalid request URL." });
  }
});

export const JavascriptExecInputSchema = TabInput.extend({
  expectedOrigin: OriginSchema,
  allowUnsafe: z.literal(true),
  code: z.string().min(1).max(65_536),
  timeoutMs: z.number().int().min(1).max(15_000).default(5000),
  untilTruthyMs: z.number().int().min(1).max(WAIT_FOR_MAX_TIMEOUT_MS).optional(),
  maxChars: z.number().int().min(1).max(50_000).default(20_000),
}).strict();

export const E2E_TOOL_DEFINITIONS = [
  { name: "javascript_exec", inputSchema: JavascriptExecInputSchema, description:
    "Execute code as an async function body in the managed tab main document's " +
    "MAIN world. Use return to produce JSON data. Requires allowUnsafe=true and " +
    "the live expectedOrigin (HTTP/S). Can mutate pages, install hooks and access " +
    "session data; output is NOT redacted. No automatic retry or rollback. " +
    "timeoutMs defaults to 5000ms (1..15000); it bounds waiting, not " +
    "background side effects. SCRIPT_TIMEOUT includes effectiveTimeoutMs and " +
    "elapsedMs for the failed run, including CDP attachment/waiting. untilTruthyMs " +
    "(max 300000) re-runs code every 500ms until it returns a truthy value and " +
    "adds matched/timedOut/elapsedMs; timeoutMs then bounds each run. " +
    "maxChars rejects " +
    "oversized JSON output. OUTPUT_TOO_LARGE includes effectiveMaxChars and " +
    "actualSerializedChars in UTF-16 code units (including JSON syntax), " +
    "without an output excerpt. Return selected fields or smaller pages; " +
    "the script has already run and side effects are not rolled back. " +
    "SCRIPT_FAILED includes bounded name/message/stack JSON " +
    "with truncated/extractionFailed flags (not redacted). Restore installed hooks yourself." },
  { name: "hover", inputSchema: HoverInputSchema, description:
    "Move the real mouse to an element ref without clicking. Supports frameId " +
    "with its issued ref. Scrolls into view; rejects obscured targets." },
  { name: "set_viewport", inputSchema: SetViewportInputSchema, description:
    "Set tab-only width/height with optional deviceScaleFactor/mobile/colorScheme. " +
    "colorScheme alone is allowed; reset=true clears metrics, media and touch emulation. Returns actual CSS viewport and DPR. " +
    "mobile=true also enables touch emulation (pointer: coarse, hover: none, maxTouchPoints=5); " +
    "mobile=false or omitted with width/height disables it. computer clicks stay mouse events. " +
    "Does not resize the browser window or other tabs." },
  { name: "inspect_element", inputSchema: InspectElementInputSchema, description:
    "Read element ref metadata without clicking or scrolling: tag, role, text, " +
    "value, safe attrs, rect, computed styles and client/scroll sizes. " +
    "Sensitive controls are redacted. Optional frameId requires its issued ref." },
  { name: "wait_for", inputSchema: WaitForInputSchema, description:
    "Wait for " +
    "attached/detached/visible/hidden/enabled/disabled/text/value/url/network_idle. " +
    "Element target: backendNodeId, CSS selector, or query/role/name/exact " +
    "(first match, re-queried). url and network_idle take no target or " +
    "frameId. text/value/url require expected; match defaults to equals (or " +
    "contains). timeoutMs is required, 0..300000; polling slows after 20s. " +
    "Returns " +
    "matched/timedOut/elapsedMs/actual. text compares textContent (CSS " +
    "text-transform not applied); for text/value, actual omits layout and a " +
    "match keeps only the text near it. hidden means absent or without " +
    "visible layout, not offscreen. network_idle counts only requests " +
    "observed since capture began (use captureNetwork before navigation); " +
    "idleMs defaults to 500. excludeResourceTypes (CDP types) and " +
    "excludeUrlPatterns (case-sensitive URL substrings, not glob/regex) skip " +
    "matching requests, at most 20 each. On timeout actual lists " +
    "pendingRequests (oldest 10) and pendingRequestsOmitted. Sensitive " +
    "content comparisons are rejected. Does not imply navigation success." },
  { name: "request", inputSchema: RequestInputSchema, description:
    "Bounded same-origin HTTP request in the managed tab's login session. " +
    "expectedOrigin is required and checked against the live document. " +
    "GET/HEAD read; POST/PUT/PATCH/DELETE require allowWrite=true. No custom " +
    "headers; body requires contentType. Never follows redirects " +
    "(code=REDIRECT_NOT_FOLLOWED, status/location null when the browser hides " +
    "them) and never retries. Returns status, allowlisted headers and bounded " +
    "text with known credentials redacted; other secrets may remain. " +
    "responseBodyFormat=binary returns bytesRead, sha256 (null when " +
    "truncated) and an unredacted prefixHex (prefixBytes default 0, max 256) " +
    "instead of text; maxBytes caps at 50000. responseBodyFormat=hashOnly " +
    "hashes to EOF without returning the body (maxBytes default 20000, max " +
    "67108864) and returns bytesRead/complete/sha256/termination " +
    "(eof|byte-limit|timeout|read-error); sha256 is null unless complete. " +
    "timeoutMs max 15000. A 206 digest covers only that range." },
] as const;
