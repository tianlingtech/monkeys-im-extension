import { GraphicsDiagnosticsInputSchema } from "./graphics-diagnostics.js";
export { GraphicsDiagnosticsInputSchema, GraphicsDiagnosticsResultSchema,
  GRAPHICS_SCAN_LIMIT, GRAPHICS_CANVAS_LIMIT } from "./graphics-diagnostics.js";
import { z } from "zod";
import { ScreenshotDiagnosticsInputSchema } from "./screenshot-diagnostics.js";
export * from "./screenshot-diagnostics.js";
import { E2E_TOOL_DEFINITIONS } from "./e2e-tools.js";
export * from "./e2e-tools.js";
import {
  ProfileNameSchema, ProfilesListInputSchema, ProfilesLaunchInputSchema,
} from "./profiles.js";
import { SetPasswordFromFileInputSchema } from "./password-input.js";
export {
  SetPasswordFromFileInputSchema, PreparedPasswordInputSchema,
  PasswordGrantSchema, PasswordGrantsSchema, PasswordInputResultSchema,
  PASSWORD_ERROR_MESSAGES, MAX_PASSWORD_BYTES, type PasswordErrorCode,
} from "./password-input.js";
import {
  MAX_PATTERN_PROGRAM_SIZE, observationPattern,
} from "./observation-pattern.js";

export { observationPattern } from "./observation-pattern.js";

const FrameIdSchema = z.string().min(1).max(256);

export const TabsContextInputSchema = z.object({
  profile: ProfileNameSchema.optional(),
  sessionId: z.string().uuid().optional(),
  mineOnly: z.boolean().optional(),
  includeClosed: z.boolean().optional(),
}).strict().refine((v) => !v.mineOnly || v.sessionId !== undefined,
  "mineOnly requires sessionId (injected by MCP).");

export const TabsCreateInputSchema = z
  .object({
    profile: ProfileNameSchema.optional(),
    url: z.url().optional(),
    sessionId: z.string().uuid().optional(),
    captureNetwork: z.boolean().optional(),
    captureConsole: z.boolean().optional(),
  })
  .strict();

export const TabsCloseInputSchema = z
  .object({
    profile: ProfileNameSchema.optional(),
    tabIds: z.array(z.number().int().positive()).min(1).optional(),
    sessionId: z.string().uuid().optional(),
    mineOnly: z.boolean().optional(),
  })
  .strict().refine((v) => v.mineOnly ? v.sessionId !== undefined
    : v.tabIds !== undefined, "Provide tabIds or mineOnly with sessionId.");

export const CookiesListInputSchema = z
  .object({
    profile: ProfileNameSchema.optional(),
    url: z.url({ protocol: /^https?$/ }).optional(),
    domain: z.string().trim().min(1).max(253)
      .regex(/^\.?[a-z0-9.-]+$/i, "domain must be a hostname.").optional(),
    name: z.string().min(1).max(4096).optional(),
  })
  .strict()
  .refine((v) => (v.url === undefined) !== (v.domain === undefined),
    "Provide exactly one of url or domain.");

export const NavigateInputSchema = z
  .object({
    profile: ProfileNameSchema.optional(),
    tabId: z.number().int().positive(),
    url: z.url(),
    captureNetwork: z.boolean().optional(),
    captureConsole: z.boolean().optional(),
    waitUntil: z.enum(["load", "domcontentloaded"]).default("load"),
  })
  .strict();

export const ScreenshotViewportSchema = z.object({
  x: z.number().finite().min(0).max(1_000_000),
  y: z.number().finite().min(0).max(1_000_000),
  width: z.number().finite().positive().max(1_000_000),
  height: z.number().finite().positive().max(1_000_000),
}).strict();

export const COMPUTER_ACTIONS = [
  "screenshot",
  "click",
  "drag",
  "type",
  "key",
  "scroll",
  "wait",
] as const;

export type ComputerAction = (typeof COMPUTER_ACTIONS)[number];

// A flat object with an action enum: top-level unions render poorly in MCP
// clients (branches get merged and only the first action survives).
export const KEY_HOLD_MAX_MS = 1000;

export const ComputerInputSchema = z
  .object({
    profile: ProfileNameSchema.optional(),
    tabId: z.number().int().positive(),
    action: z.enum(COMPUTER_ACTIONS),
    clickCount: z.number().int().min(1).max(3).optional(),
    toCoordinate: z.tuple([z.number().nonnegative(), z.number().nonnegative()])
      .optional(),
    format: z.enum(["png", "jpeg"]).optional(),
    quality: z.number().int().min(1).max(100).optional(),
    scale: z.number().min(0.1).max(1).optional(),
    clip: z.object({ x: z.number().nonnegative(), y: z.number().nonnegative(),
      width: z.number().positive(), height: z.number().positive() }).strict()
      .optional(),
    coordinate: z
      .tuple([z.number().nonnegative(), z.number().nonnegative()])
      .optional(),
    backendNodeId: z.number().int().positive().optional(),
    frameId: FrameIdSchema.optional(),
    text: z.string().max(65_536).optional(),
    key: z.string().min(1).optional(),
    holdMs: z.number().int().min(0).max(KEY_HOLD_MAX_MS).optional(),
    modifiers: z
      .array(z.enum(["Alt", "Control", "Meta", "Shift"]))
      .max(4)
      .optional(),
    direction: z.enum(["up", "down", "left", "right"]).optional(),
    distance: z.number().positive().optional(),
    savePath: z.string().min(1).max(4096)
      .refine((value) => !value.includes("\0"), "Path must not contain NUL.")
      .optional(),
    overwrite: z.boolean().optional(),
    milliseconds: z.number().int().min(0).max(10_000).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.frameId !== undefined &&
      (!["click", "type"].includes(value.action) || value.backendNodeId === undefined ||
        value.coordinate !== undefined)) {
      context.addIssue({ code: "custom", path: ["frameId"],
        message: "Frame selection requires click/type with backendNodeId only." });
    }
    if ((value.savePath !== undefined || value.overwrite !== undefined)
      && value.action !== "screenshot") {
      context.addIssue({ code: "custom", message:
        "savePath/overwrite are only supported for screenshot." });
    }
    if (value.overwrite !== undefined && value.savePath === undefined) {
      context.addIssue({ code: "custom", message: "overwrite requires savePath." });
    }
    for (const key of ["format", "quality", "scale", "clip"] as const) {
      if (value[key] !== undefined && value.action !== "screenshot") {
        context.addIssue({ code: "custom", message: `${key} requires screenshot.` });
      }
    }
    if (value.quality !== undefined && value.format !== "jpeg") {
      context.addIssue({ code: "custom", message: "quality requires jpeg." });
    }
    if (value.clickCount !== undefined && value.action !== "click") {
      context.addIssue({ code: "custom", message: "clickCount requires click." });
    }
    if (value.toCoordinate !== undefined && value.action !== "drag") {
      context.addIssue({ code: "custom", message: "toCoordinate requires drag." });
    }
    if (value.holdMs !== undefined && value.action !== "key") {
      context.addIssue({ code: "custom", path: ["holdMs"],
        message: "holdMs requires key." });
    }
    if (value.action === "type" && value.coordinate !== undefined) {
      context.addIssue({ code: "custom", message: "Type uses backendNodeId or focus." });
    }
    if (value.action === "drag" && value.backendNodeId !== undefined) {
      context.addIssue({ code: "custom", message: "Drag uses coordinates only." });
    }
    const missing = missingComputerFields(value);
    if (missing.length > 0) {
      context.addIssue({
        code: "custom",
        path: [missing[0]!],
        message: `action "${value.action}" requires ${missing.join(", ")}.`,
      });
    }
    if (value.action === "click") {
      const provided =
        Number(Boolean(value.coordinate)) + Number(Boolean(value.backendNodeId));
      if (provided !== 1) {
        context.addIssue({
          code: "custom",
          path: ["coordinate"],
          message: "Provide exactly one of coordinate or backendNodeId.",
        });
      }
    }
  });

const COMPUTER_REQUIRED_FIELDS: Record<ComputerAction, readonly string[]> = {
  screenshot: [],
  click: [],
  drag: ["coordinate", "toCoordinate"],
  type: ["text"],
  key: ["key"],
  scroll: ["direction", "distance"],
  wait: ["milliseconds"],
};

function missingComputerFields(value: Record<string, unknown>): string[] {
  const action = value["action"] as ComputerAction;
  return COMPUTER_REQUIRED_FIELDS[action].filter(
    (field) => value[field] === undefined,
  );
}

export const ReadPageInputSchema = z
  .object({
    profile: ProfileNameSchema.optional(),
    tabId: z.number().int().positive(),
    maxChars: z.number().int().min(1_000).max(200_000).default(50_000),
    frameId: FrameIdSchema.optional(),
  })
  .strict();

export const GetPageTextInputSchema = ReadPageInputSchema.omit({ frameId: true }).extend({
  includeFrames: z.boolean().default(false),
});

export const FIND_MAX_MATCHES = 20;

export const FindInputSchema = z
  .object({
    timeoutMs: z.number().int().min(0).max(20_000).optional(),
    profile: ProfileNameSchema.optional(),
    tabId: z.number().int().positive(),
    frameId: FrameIdSchema.optional(),
    within: z.number().int().positive().optional(),
    nth: z.number().int().min(0).max(100000).optional(),
    near: z.string().trim().min(1).max(200).optional(),
    query: z.string().min(1).max(200).optional(),
    role: z.string().min(1).max(100)
      .refine((value) => value.trim().length > 0, "Role cannot be blank.").optional(),
    name: z.string().max(200).optional(),
    exact: z.boolean().default(false),
    selector: z.string().trim().min(1).max(500).optional(),
    includeBox: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.query !== undefined || value.role !== undefined ||
    value.name !== undefined || value.selector !== undefined,
  "Provide query, role, name or selector.")
  .refine((value) => value.selector === undefined || value.frameId === undefined,
    { path: ["selector"], message: "selector supports the main frame only." })
  .refine((value) => !value.includeBox || value.frameId === undefined,
    { path: ["includeBox"], message: "includeBox supports the main frame only." })
  .refine((value) => !value.exact || value.name !== undefined,
    { path: ["name"], message: "Exact matching requires name." })
  .refine((value) => value.name === undefined || value.name.trim().length > 0 ||
    value.exact, { path: ["name"], message: "A blank name requires exact matching." });

export const FormInputInputSchema = z
  .object({
    profile: ProfileNameSchema.optional(),
    tabId: z.number().int().positive(),
    frameId: FrameIdSchema.optional(),
    backendNodeId: z.number().int().positive(),
    value: z.union([z.string().max(65_536), z.boolean(), z.number()]).optional(),
    clear: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => (v.value === undefined) !== (v.clear === undefined),
    "Provide exactly one of value or clear.");

export const MAX_INPUT_FILES = 10;
export const InputFilePathSchema = z.string().min(1).max(4096)
  .regex(/^(?:\/|[a-zA-Z]:[\\/]|\\\\)/, "Use absolute file paths.")
  .refine((value) => !value.includes("\0"), "File paths must not contain NUL.");

export const SetInputFilesInputSchema = z.object({
  profile: ProfileNameSchema.optional(),
  tabId: z.number().int().positive(),
  frameId: FrameIdSchema.optional(),
  backendNodeId: z.number().int().positive(),
  files: z.array(InputFilePathSchema).max(MAX_INPUT_FILES),
}).strict();

export const InputFileMetadataSchema = z.object({
  name: z.string().min(1).max(4096),
  size: z.number().int().nonnegative(),
}).strict();

export const PreparedFileInputInputSchema = SetInputFilesInputSchema.extend({
  verifiedFiles: z.array(InputFileMetadataSchema).max(MAX_INPUT_FILES),
}).refine((value) => value.files.length === value.verifiedFiles.length, {
  path: ["verifiedFiles"], message: "Verified file count must match paths.",
});

const ObservationInputSchema = z.object({
  profile: ProfileNameSchema.optional(),
  tabId: z.number().int().positive(),
  limit: z.number().int().min(1).max(200).default(100),
  clear: z.boolean().default(false),
  includeSubSessions: z.boolean().default(false),
  patternMode: z.enum(["substring", "regex"]).optional(),
});

function checkObservationPattern(
  pattern: string | undefined,
  mode: "substring" | "regex" | undefined,
  key: string,
  context: z.RefinementCtx,
): void {
  if (mode !== "regex") return;
  if (pattern === undefined) {
    context.addIssue({ code: "custom", path: [key],
      message: "Regex mode requires a pattern." });
    return;
  }
  if (pattern.length < 1 || pattern.length > 200) return;
  try {
    observationPattern(pattern, mode, false);
  } catch {
    context.addIssue({ code: "custom", path: [key],
      message: "Invalid, unsupported or overly complex RE2 regular expression." });
  }
}

export const ReadConsoleMessagesInputSchema = ObservationInputSchema.extend({
  pattern: z.string().min(1).max(200).optional(),
  onlyErrors: z.boolean().default(false),
  excludeExtensions: z.boolean().optional(),
}).strict().superRefine((value, context) => {
  checkObservationPattern(value.pattern, value.patternMode, "pattern", context);
});

export const ReadNetworkRequestsInputSchema = ObservationInputSchema.extend({
  excludeExtensions: z.boolean().optional(),
  excludeDataUrls: z.boolean().optional(),
  states: z.array(z.enum(["pending", "redirected", "finished", "failed"]))
    .min(1).max(4).optional(),
  urlPattern: z.string().min(1).max(200).optional(),
}).strict().superRefine((value, context) => {
  checkObservationPattern(value.urlPattern, value.patternMode, "urlPattern", context);
});

export const ReadNetworkRequestInputSchema = z.object({
  profile: ProfileNameSchema.optional(),
  tabId: z.number().int().positive(),
  requestId: z.string().min(1).max(1024),
  maxChars: z.number().int().min(1).max(50_000).default(20_000),
  includeHeaders: z.boolean().default(true),
  includeBody: z.boolean().default(true),
  responseBodyFormat: z.enum(["text", "binary"]).optional(),
  prefixBytes: z.number().int().min(0).max(256).optional(),
  includeRequestBody: z.boolean().default(false),
  requestBodyFormat: z.enum(["text", "base64", "multipart"]).optional(),
  sessionId: z.string().min(1).max(1024).optional(),
}).strict().superRefine((value, context) => {
  if (value.responseBodyFormat !== undefined && !value.includeBody) {
    context.addIssue({ code: "custom", message: "Response format requires includeBody." });
  }
  if (value.prefixBytes !== undefined && value.responseBodyFormat !== "binary") {
    context.addIssue({ code: "custom", message: "prefixBytes requires binary response." });
  }
  if (value.requestBodyFormat !== undefined && !value.includeRequestBody) {
    context.addIssue({ code: "custom", path: ["requestBodyFormat"],
      message: "Request body format requires includeRequestBody=true." });
  }
});

export const HISTORY_MAX_RECORDS = 1000;
export const HISTORY_MAX_BYTES = 2_000_000;
export const ObservationHistoryInputSchema = z.object({
  profile: ProfileNameSchema.optional(),
  action: z.enum(["status", "configure", "read", "clear"]),
  enabled: z.boolean().optional(),
  tabId: z.number().int().positive().optional(),
  captureId: z.string().uuid().optional(),
  kind: z.enum(["console", "network"]).optional(),
  beforeId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(200).optional(),
}).strict().superRefine((value, context) => {
  if (value.action === "configure" && value.enabled === undefined) {
    context.addIssue({ code: "custom", path: ["enabled"],
      message: "Configure requires enabled." });
  }
  if (value.action !== "configure" && value.enabled !== undefined) {
    context.addIssue({ code: "custom", path: ["enabled"],
      message: "Enabled is only valid for configure." });
  }
  if (value.action === "read") return;
  for (const field of ["tabId", "captureId", "kind", "beforeId", "limit"] as const) {
    if (value[field] !== undefined) context.addIssue({ code: "custom", path: [field],
      message: "Query fields are only valid for read." });
  }
});

export const TOOL_DEFINITIONS = [
  {
    name: "tabs_context",
    description:
      "List managed tabs: id, URL, title, active, ownerSessionId and ownerKind " +
      "(mcp, relay or null). relayOwnerId is the live relay connection id; " +
      "relay tabs with another id were left by an ended connection. " +
      "extensionVersion is the extension loaded in this profile; use it to " +
      "confirm a reload. mineOnly filters to this MCP process. " +
      "includeClosed=true adds closedTabs (latest 100, 24h): result is the MIE " +
      "close attempt, closedAt the actual Chrome event; external closes have " +
      "null result/closer; no URLs. With includeClosed=true and mineOnly=false, " +
      "lifecycleDiagnostics adds the latest 50 local metadata events, storage " +
      "status and retention (200 records, 7 days). No URLs/titles/content; " +
      "failed native tab-strip close clicks are not observable.",
    inputSchema: TabsContextInputSchema,
  },
  {
    name: "tabs_create",
    description: "Create a background tab and return tabId/ownerSessionId. " +
      "Without capture flags, it does not wait for navigation or load. " +
      "With captureNetwork/captureConsole and a URL, it enables capture BEFORE " +
      "navigation and waits for load. Load does not imply application readiness; " +
      "wait_for the expected element or state before interacting. " +
      "MCP injects owner session.",
    inputSchema: TabsCreateInputSchema,
  },
  {
    name: "tabs_close",
    description:
      "Close explicit tabIds, or mineOnly=true for tabs owned by this MCP " +
      "process (tabIds then restrict further). Tabs not found in this profile " +
      "are listed in missingTabIds while the rest close; TAB_GONE only when " +
      "none exist here (they may belong to another profile). Keeps the " +
      "profile's last window open. A lost response does not confirm closure; " +
      "verify before retrying.",
    inputSchema: TabsCloseInputSchema,
  },
  {
    name: "navigate",
    description: "Navigate and wait for lifecycle. captureNetwork/captureConsole enable capture BEFORE navigation.",
    inputSchema: NavigateInputSchema,
  },
  {
    name: "computer",
    description:
      "Capture pixels or send mouse, keyboard, scroll and wait actions. " +
      "Coordinates are viewport CSS pixels, not scaled image pixels; re-capture " +
      "after scroll or layout changes. action=screenshot: PNG or format=jpeg " +
      "(quality=1..100), scale=0.1..1, optional viewport-relative clip. " +
      "savePath saves under MIE_SCREENSHOT_DIR (default " +
      "cwd/.e2e-test/screenshots) as .png/.jpg/.jpeg; overwrite=true replaces " +
      "an existing file. The result includes screenshotViewport and " +
      "coordinateMapping: viewportX=origin.x+imageX*cssPixelsPerImagePixel.x " +
      "(same for Y). action=click: exactly one of coordinate [x, y] or " +
      "backendNodeId (a [ref_N] from read_page/find); clickCount=1..3; check " +
      "the returned hit. Hit attributes omit value, summarize data URLs as " +
      "MIME/length without payload, and cap values at 512 UTF-16 code units, " +
      "names at 128, count at 32 and serialized attributes JSON at 4096. " +
      "attributesTruncated marks summaries/truncation; attributesOmitted counts " +
      "budget-omitted pairs. Other attribute data is not generally redacted. " +
      "action=drag: coordinate to toCoordinate. action=type: " +
      "inserts text at the current selection; backendNodeId focuses an editable " +
      "target first, otherwise the focused editable element is used (waits up " +
      "to 250ms, errors if none) and the result names it in target. Use " +
      "form_input to replace or clear. Canvas-drawn inputs without a DOM editable " +
      "are not type targets: click to focus, then try individual key actions " +
      "and verify the result. action=key: key plus optional modifiers and " +
      `holdMs (0-${KEY_HOLD_MAX_MS}, default 0). Each call presses and releases ` +
      "the key on the same tab. Holding does not generate repeated keydown events. " +
      "action=scroll: direction + distance (px) at coordinate (default viewport " +
      "center); nested scroll containers need their own coordinate. " +
      "action=wait: milliseconds (max 10000). frameId applies to backendNodeId " +
      "click/type only and needs a ref issued for that frame.",
    inputSchema: ComputerInputSchema,
  },
  {
    name: "read_page",
    description: "Read a text representation of the accessibility tree. " +
      "Optional frameId selects a current frame, including OOPIF, " +
      "from get_page_text includeFrames. Scoped refs are opaque issued numbers, " +
      "not native CDP node ids; use the same frameId with returned refs.",
    inputSchema: ReadPageInputSchema,
  },
  {
    name: "get_page_text",
    description:
      "Extract main-frame body text with title, URL, and source. " +
      "includeFrames=true returns JSON text with up to 32 main/iframe/OOPIF " +
      "records, frame IDs, parent IDs, text or per-frame errors. " +
      "maxChars bounds the entire output; omitted/truncated mark partial output.",
    inputSchema: GetPageTextInputSchema,
  },
  {
    name: "find",
    description:
      `Find up to ${FIND_MAX_MATCHES} elements in the accessibility tree; all ` +
      "provided filters must match. query: case-insensitive substring match on " +
      "role, name or value. role: whole role, case-insensitive. name: " +
      "whitespace-collapsed, case-insensitive substring, or exact=true for " +
      "case-sensitive whole name (a blank name requires exact=true). selector: " +
      "main-frame CSS selector such as [data-testid=\"x\"]. Provide at least one " +
      "of them. Returns refs in document order. within limits to descendants of " +
      "a ref. near ranks by tree distance to matching text. nth picks a " +
      "zero-based match before the cap. includeBox=true (main frame) appends " +
      "box=[x,y,width,height] in viewport CSS pixels to tell same-named " +
      "elements apart. timeoutMs=0..20000 retries while nothing matches and " +
      "returns matched/timedOut/elapsedMs. frameId searches a frame and returns " +
      "refs valid only with that frameId. AX-disabled matches append disabled=true; " +
      "absence does not guarantee actionability. This is a snapshot, not a wait " +
      "for enabled state. Not natural language understanding.",
    inputSchema: FindInputSchema,
  },
  {
    name: "form_input",
    description: "Set an input, textarea, select or contenteditable value by node ref. " +
      "clear=true empties it (same as value=\"\"). Uses native input/textarea setters and input/change events for controlled forms. " +
      "Credential and verification fields are rejected. Recognized public token " +
      "counts, token names and saved API key IDs are supported in matching native " +
      "controls. Results return checked/matched status without page values or " +
      "page exception text. " +
      "With frameId, backendNodeId must be an issued read_page/find ref " +
      "from that frame, not a native CDP node id.",
    inputSchema: FormInputInputSchema,
  },
  {
    name: "read_console_messages",
    description:
      "Read console calls and uncaught errors for the tab. The first call " +
      "starts capture, so call it before triggering the action. pattern is a " +
      "case-insensitive substring on level or text; patternMode=regex uses RE2 " +
      "(inline flags allowed, no lookaround/backreferences, at most " +
      `${MAX_PATTERN_PROGRAM_SIZE} compiled instructions). ` +
      "excludeExtensions=true hides chrome-extension:// sources. " +
      "includeSubSessions=true adds iframe and worker sessions; their entries " +
      "carry source, and subSessions reports readiness. Returns the latest " +
      "limit entries (1..200, default 100), oldest first; the capture buffer " +
      "keeps up to 500 across navigation until " +
      "detach, close or restart. clear empties all entries after reading, not " +
      "opt-in history (use observation_history).",
    inputSchema: ReadConsoleMessagesInputSchema,
  },
  {
    name: "read_network_requests",
    description:
      "Known authentication query values, including _vercel_jwt/_vercel_jwe, " +
      "are masked before URL caching/truncation; ordinary query values remain. " +
      "Read request summaries for the tab. The first call starts capture, so " +
      "call it before triggering the action; an empty result only covers " +
      "captured traffic. urlPattern is a case-sensitive URL substring; " +
      "patternMode=regex uses RE2 (inline flags allowed, no " +
      `lookaround/backreferences, at most ${MAX_PATTERN_PROGRAM_SIZE} compiled ` +
      "instructions). states selects any of pending/redirected/finished/failed. " +
      "excludeExtensions/excludeDataUrls hide chrome-extension:// and data: " +
      "URLs. Filters combine with AND before limit. includeSubSessions=true " +
      "adds iframe and worker sessions; their entries carry source, and " +
      "subSessions reports readiness. Returns the latest limit entries " +
      "(1..200, default 100), oldest first; the capture buffer keeps up to 500 " +
      "across navigation until detach, close or restart. " +
      "status is the CDP response status; a revalidated cached response " +
      "may show 200 while read_network_request responseHeaders.statusCode " +
      "from extra-info shows 304. Extra-info may be pending or unavailable. " +
      "receivedAt is when the request started (epoch ms); durationMs runs from " +
      "it to finish or failure. " +
      "clear empties all entries after reading, not opt-in history (use " +
      "observation_history). Use read_network_request for headers and bodies.",
    inputSchema: ReadNetworkRequestsInputSchema,
  },
  {
    name: "read_network_request",
    description:
      "Read one captured request's latest redirect hop by tabId and requestId. " +
      "request.status is the CDP response status; responseHeaders.statusCode " +
      "when source=extra-info is the network status (cached revalidation may " +
      "show 200 vs 304). Extra-info may be pending or unavailable. " +
      "(capture starts with read_network_requests). sessionId defaults to the " +
      "main session; pass a child entry's source.sessionId for its details. " +
      "Returns bounded headers with known authentication fields redacted; not a " +
      "byte-for-byte wire capture. includeHeaders=false omits both header maps. " +
      "includeBody defaults to true and reads a finished text/JSON " +
      "response up to maxChars; responseBodyFormat=binary returns byteLength, " +
      "sha256 and prefixBytes hex (0..256, default 0), max 1 MiB. " +
      "includeRequestBody=true reads the request body; requestBodyFormat is " +
      "text (default; text/JSON/form-urlencoded), base64 (non-text bytes, not " +
      "redacted, completeness unknown) or multipart (fields with known " +
      "credentials redacted, file content omitted, always partial). Total " +
      "output is limited to 50000 characters. Bodies are read on demand, never " +
      "cached, and may be evicted by Chrome. includeHeaders=false does not " +
      "disable body reading. Use includeBody=false for metadata of failed, " +
      "pending or redirected requests, or unavailable bodies. Unreadable bodies return " +
      "with body/requestBody.state=unavailable and reason=not_finished, expired " +
      "or too_large; metadata and independently readable bodies remain available. " +
      "Check each body state before using it. Invalid formats, malformed data, " +
      "unknown CDP failures and stale observations still fail the whole call. " +
      "Text/request raw CDP strings are limited to 1048576 UTF-16 code units " +
      "before decoding/truncation; lowering maxChars does not bypass this limit. " +
      "Use includeRequestBody=false to omit request-body reading. " +
      "requestBody.state=absent requires an explicit native hasPostData=false; " +
      "a missing signal is not proof of no body. With missing presence/MIME " +
      "metadata, text mode probes Chrome; no post data returns unavailable/expired " +
      "and may mean no body or data no longer retained. " +
      "Request URLs and header URLs (including relative Location) mask known " +
      "authentication query values, including _vercel_jwt/_vercel_jwe, before " +
      "caching/truncation. Redaction covers known credentials only; other sensitive " +
      "body data may remain.",
    inputSchema: ReadNetworkRequestInputSchema,
  },
  {
    name: "set_input_files",
    description:
      "Select local files on input[type=file] by node ref. files is required: " +
      "0..10 absolute paths of readable regular files; [] clears. Rejects " +
      "disabled or directory controls and multiple files on a single-file " +
      "input. Returns files, cleared, verification=current-state|trusted-event " +
      "and inputState=retained|cleared|removed|changed. It does not submit the " +
      "form, retry, or confirm upload completion. FILE_SELECTION_UNCONFIRMED " +
      "means the page may already have processed the files; inspect before " +
      "retrying. With frameId, backendNodeId must be a ref issued for that " +
      "frame.",
    inputSchema: SetInputFilesInputSchema,
  },
  {
    name: "observation_history",
    description:
      "Manage opt-in local observation history: status, configure, read, clear. " +
      "Recording defaults off and only covers observations already enabled in " +
      "MIE. configure requires enabled; disabling keeps saved records. read " +
      "accepts optional tabId, captureId, kind, beforeId and limit (default " +
      "100), newest first with nextCursor; expired cursors fail. clear removes " +
      "this history only. History survives extension restart. No headers or " +
      "bodies are saved; known credentials and URL query/userinfo/fragment are " +
      "removed, other sensitive text may remain.",
    inputSchema: ObservationHistoryInputSchema,
  },
  {
    name: "set_password_from_file",
    description:
      "Set a top-level input[type=password] from an explicitly granted local file. " +
      "Never supply the password as a tool argument. Configure grants locally in " +
      "~/.config/mie/password-grants.json (version=1, grants array); no MCP tool " +
      "creates grants. Each grant binds exact filePath, expectedOrigin, " +
      "expectedPathname and profile; an omitted grant profile permits only default. " +
      "Both grant and password files must be current-user 0600 regular files " +
      "at canonical absolute paths. Parent directories must be owned by the " +
      "current user or root; group/other writable parents require the sticky bit. " +
      "The password file is at most 4096 UTF-8 bytes, " +
      "without trimming. Rejects symlinks, empty files and NUL. " +
      "Checks the live document, origin, pathname and password input atomically. " +
      "Returns only ok and backendNodeId, with fixed safe errors. Does not submit " +
      "or retry. Input/change handlers still run; page scripts and later " +
      "observations are outside the no-echo guarantee. No iframe support.",
    inputSchema: SetPasswordFromFileInputSchema,
  },
  {
    name: "profiles_list",
    description: "List online named Chrome profiles. serverVersion identifies this " +
      "running MCP process product version, not the extension or bridge version. " +
      "Browser tools accept an " +
      "optional profile name; omission always selects default, with no fallback. " +
      "Tab IDs and element references belong only to their originating profile.",
    inputSchema: ProfilesListInputSchema,
  },
  ...E2E_TOOL_DEFINITIONS,
  {
    name: "profiles_launch",
    description: "Start an offline Chrome profile using an explicit local launch " +
      "mapping configured by MIE_PROFILE_LAUNCH_CONFIG. profile is required; " +
      "MIE names are not Chrome profile directory names. Wait for a verified " +
      "online identity, up to timeoutMs (default 10000, maximum 60000). " +
      "Already-online profiles return without launching. Does not replay " +
      "previous operations. Timeout does not stop the browser; check " +
      "profiles_list before retrying.",
    inputSchema: ProfilesLaunchInputSchema,
  },
  {
    name: "screenshot_diagnostics",
    description:
      "Read local screenshot diagnostic metadata, newest first, or clear this " +
      "profile's records. action defaults to read; diagnosticId/tabId filters " +
      "and limit (default 20, max 150) apply to read. Takes no screenshot and " +
      "does not attach or activate tabs; closed tabs can be queried. Records " +
      "are kept 7 days, capped at 50 successes, 50 failures and 50 unfinished " +
      "calls. Caller and CDP outcomes are recorded separately; a timeout does " +
      "not cancel Chrome. No pixels, URLs, titles or page content. Check " +
      "storage status; unwritten history is not guaranteed.",
    inputSchema: ScreenshotDiagnosticsInputSchema,
  },
  {
    name: "graphics_diagnostics",
    description: "Read bounded canvas layout metadata in a managed tab's selected " +
      "frame, including opaque/OOPIF frames and open shadow roots. No AX node ref " +
      "is needed. Returns buffer dimensions, CSS rectangles, CSS visibility and " +
      "intersection with that frame's viewport. Does not check occlusion or " +
      "ancestor-frame visibility. Never calls getContext, reads pixels, mutates " +
      "DOM or refreshes the page; WebGL context-loss state is unknown without an " +
      "existing context reference. Fixed numeric/boolean/enumerated output only: " +
      "no URLs, text, attributes, form values, credentials or arbitrary objects. " +
      "Layout reads can force layout. Scans at most 2000 elements; maxCanvases " +
      "defaults to 10 (1..20). truncated means a scan/output limit was reached.",
    inputSchema: GraphicsDiagnosticsInputSchema,
  },
  {
    name: "cookies_list",
    description:
      "Read-only cookie listing for this profile. url lists cookies Chrome " +
      "would send to that http(s) URL (parent-domain cookies included); domain " +
      "lists cookies whose domain equals or is a subdomain of it. Optional " +
      "exact name filter. Returns name, domain, hostOnly, path, expires (ISO, " +
      "null for session), httpOnly, secure, sameSite, valueLength and " +
      "valueSha256 (first 12 hex). Values are never returned; compare a known " +
      "candidate by its sha256 prefix. At most 200 cookies.",
    inputSchema: CookiesListInputSchema,
  },
] as const;

export type ToolDefinition = (typeof TOOL_DEFINITIONS)[number];
export type ToolName = ToolDefinition["name"];

export const TOOL_DEFINITION_MAP = new Map<ToolName, ToolDefinition>(
  TOOL_DEFINITIONS.map((definition) => [definition.name, definition]),
);

export function isToolName(value: string): value is ToolName {
  return TOOL_DEFINITION_MAP.has(value as ToolName);
}
