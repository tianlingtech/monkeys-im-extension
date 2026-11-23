import { z } from "zod";
import { DEFAULT_SERVER_ORIGIN, ServerOriginSchema } from "./server-origin.js";
import { LocaleSchema } from "./locales.js";

export const ApprovalDescriptionSchema = z.string().max(500).trim().min(1);

export const CHAT_PORT = "mie.monkeys.chat.v1";
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10;
export const MembershipTierSchema = z.enum(["free", "plus", "pro", "ultra"]);
export const PickerTieringSchema = z
  .object({
    defaultId: z.string(),
    featuredIds: z.array(z.string()),
    showcaseIds: z.array(z.string()),
    moreModelIds: z.array(z.string()).optional(),
    userDefaultId: z.string().optional(),
    userDefaultLockedId: z.string().optional(),
  })
  .strict();

export const CatalogModelSchema = z.object({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  provider: z.string().max(128),
  providerRank: z.number().nullable().optional(),
  description: z.string().max(6000).optional(),
  selectable: z.boolean(),
  active: z.boolean(),
  audienceHidden: z.boolean(),
  runtimeSelectable: z.boolean().optional(),
  featured: z.boolean().optional(),
  capabilities: z.object({ tools: z.boolean(), reasoning: z.boolean().optional() }),
  inputModalities: z.array(z.enum(["text", "image", "file", "video", "audio"])),
  reasoningEffort: z
    .object({ levels: z.array(z.string()), default: z.string() })
    .nullable(),
  requiredMembershipTier: MembershipTierSchema,
  effortMembershipTiers: z.record(z.string(), MembershipTierSchema),
  inputTokenPrice: z.number().finite().nonnegative().optional(),
  outputTokenPrice: z.number().finite().nonnegative().optional(),
  baseInputTokenPrice: z.number().finite().nonnegative().optional(),
  baseOutputTokenPrice: z.number().finite().nonnegative().optional(),
  contextWindow: z.number().nonnegative().optional(),
  pickerRank: z.number().nullable().optional(),
  moreModelsVisible: z.boolean().nullable().optional(),
  pickerMark: z.enum(["hot", "new"]).nullable().optional(),
  openRouterFree: z.boolean().optional(),
  freeModelFee: z.boolean().optional(),
});

export const ChatModelSchema = CatalogModelSchema.extend({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(256),
  provider: z.string().max(128).default(""),
  tools: z.boolean(),
  vision: z.boolean(),
  efforts: z.array(z.string().max(64)).max(16).default([]),
  defaultEffort: z.string().max(64).optional(),
  inputPrice: z.number().finite().nonnegative().nullable(),
  outputPrice: z.number().finite().nonnegative().nullable(),
  priceUnit: z.string().max(128),
}).strict();
export type ChatModel = z.infer<typeof ChatModelSchema>;

export const AttachmentSchema = z
  .object({
    id: z.string().min(1).max(256),
    name: z.string().min(1).max(512),
    mediaType: z.string().max(128),
    status: z.enum(["uploading", "ready", "error"]),
  })
  .strict();
export type ChatAttachment = z.infer<typeof AttachmentSchema>;

export const ChatStateSchema = z
  .object({
    serverOrigin: ServerOriginSchema.default(DEFAULT_SERVER_ORIGIN),
    phase: z.enum([
      "signed_out",
      "signing_in",
      "signing_out",
      "ready",
      "running",
      "stopping",
    ]),
    user: z
      .object({ name: z.string().max(256), locale: LocaleSchema.default("en") })
      .strict()
      .optional(),
    models: z.array(ChatModelSchema).max(5000),
    defaultModelId: z.string().max(256).optional(),
    pickerTiering: PickerTieringSchema.optional(),
    viewerMembershipTier: MembershipTierSchema.default("free"),
    priceFactor: z.number().finite().positive().optional(),
    balance: z.string().max(128).optional(),
    loginCode: z.string().max(64).optional(),
    attachments: z.array(AttachmentSchema).max(MAX_ATTACHMENTS),
  })
  .strict();
export type ChatState = z.infer<typeof ChatStateSchema>;

export const ChatMessageSchema = z
  .object({
    id: z.string().min(1).max(256),
    role: z.enum(["user", "assistant"]),
    text: z.string().max(2_000_000),
    files: z.array(z.string().max(512)).max(MAX_ATTACHMENTS).default([]),
  })
  .strict();
export type ChatMessage = z.infer<typeof ChatMessageSchema>;

export const ChatCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("ping") }).strict(),
  z.object({ type: z.literal("initialize"), windowId: z.number().int() }).strict(),
  z.object({ type: z.literal("login") }).strict(),
  z.object({ type: z.literal("cancel_login") }).strict(),
  z.object({ type: z.literal("logout") }).strict(),
  z.object({ type: z.literal("new_chat") }).strict(),
  z.object({ type: z.literal("stop") }).strict(),
  z.object({
    type: z.literal("approve_action"),
    id: z.string().uuid(),
    allowed: z.boolean(),
  }).strict(),
  z
    .object({
      type: z.literal("send"),
      text: z.string().trim().max(32_000),
      modelId: z.string().min(1).max(256),
      effort: z.string().max(64).optional(),
      shareTab: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal("upload"),
      id: z.string().uuid(),
      name: z.string().min(1).max(512),
      mediaType: z.string().max(128),
      base64: z
        .string()
        .min(1)
        .max(Math.ceil(MAX_FILE_BYTES / 3) * 4)
        .regex(/^[A-Za-z0-9+/]*={0,2}$/),
    })
    .strict(),
  z
    .object({ type: z.literal("remove_attachment"), id: z.string().min(1).max(256) })
    .strict(),
  z
    .object({
      type: z.literal("resource"),
      requestId: z.string().uuid(),
      resource: z.enum(["favorites", "defaults", "balance", "membership"]),
      method: z.enum(["GET", "PATCH", "PUT"]),
      body: z.unknown().optional(),
    })
    .strict(),
]);
export type ChatCommand = z.infer<typeof ChatCommandSchema>;

export const ChatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("state"), state: ChatStateSchema }).strict(),
  z
    .object({
      type: z.literal("message"),
      message: ChatMessageSchema,
      replacesId: z.string().min(1).max(256).optional(),
    })
    .strict(),
  z.object({ type: z.literal("reset") }).strict(),
  z.object({ type: z.literal("connection_closed") }).strict(),
  z.object({
    type: z.literal("approval"),
    id: z.string().uuid(),
    name: z.string().max(128),
    details: z.string().max(8000),
    description: ApprovalDescriptionSchema.optional(),
  }).strict(),
  z.object({ type: z.literal("approval_closed"), id: z.string().uuid() }).strict(),
  z.object({ type: z.literal("notice"), text: z.string().max(2000) }).strict(),
  z.object({ type: z.literal("accepted") }).strict(),
  z
    .object({
      type: z.literal("resource_result"),
      requestId: z.string().uuid(),
      data: z.unknown().optional(),
      error: z.string().max(2000).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("tool"),
      id: z.string().max(256),
      name: z.string().max(128),
      status: z.enum(["running", "done", "error"]),
    })
    .strict(),
]);
export type ChatEvent = z.infer<typeof ChatEventSchema>;
