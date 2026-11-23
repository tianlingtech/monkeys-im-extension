import { z } from "zod";

export const ProfileNameSchema = z.string().min(1).max(48)
  .regex(/^[a-z0-9][a-z0-9_-]*$/);
export const ProfileNoteSchema = z.string().max(200);
export const ProfileConfigSchema = z.object({
  id: z.uuid(), name: ProfileNameSchema, note: ProfileNoteSchema.optional(),
}).strict();
export const ProfileIdentitySchema = ProfileConfigSchema.extend({
  instanceId: z.uuid(),
});
export type ProfileConfig = z.infer<typeof ProfileConfigSchema>;
export type ProfileIdentity = z.infer<typeof ProfileIdentitySchema>;

const AbsolutePathSchema = z.string().min(1).max(4096).startsWith("/")
  .refine((value) => !value.includes("\0"));
export const ProfileDiscoveryRecordSchema = z.object({
  version: z.literal(1),
  profile: ProfileIdentitySchema,
  socketPath: AbsolutePathSchema,
  cdpEndpointPath: AbsolutePathSchema,
  pid: z.number().int().positive(),
}).strict();
export type ProfileDiscoveryRecord = z.infer<typeof ProfileDiscoveryRecordSchema>;
export const ProfilesListInputSchema = z.object({}).strict();
export const ProfilesLaunchInputSchema = z.object({
  profile: ProfileNameSchema,
  timeoutMs: z.number().int().min(1).max(60_000).default(10_000),
}).strict();
export const ProfilesLaunchResultSchema = z.object({
  profile: ProfileIdentitySchema,
  status: z.literal("online"),
  launched: z.boolean(),
}).strict();
export const ProfilesListResultSchema = z.object({
  serverVersion: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
  profiles: z.array(ProfileIdentitySchema.extend({ status: z.literal("online") })),
}).strict();
export const ProfileRegisterFrameSchema = z.object({
  type: z.literal("profile_register"), profile: ProfileConfigSchema,
}).strict();
export const ProfileStatusFrameSchema = z.object({
  type: z.literal("profile_status"),
  status: z.enum(["online", "error"]),
  code: z.enum(["PROFILE_CONFLICT", "PROFILE_IDENTITY_MISMATCH", "NOT_SENT"])
    .optional(),
}).strict();

export function sameProfile(left: ProfileIdentity, right: ProfileIdentity): boolean {
  return left.id === right.id && left.name === right.name
    && left.instanceId === right.instanceId;
}
