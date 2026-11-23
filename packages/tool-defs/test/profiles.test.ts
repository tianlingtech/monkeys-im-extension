import { expect, it } from "vitest";
import { z } from "zod";
import { TOOL_DEFINITIONS } from "../src/schemas.js";
import {
  ProfileNameSchema, ProfileIdentitySchema, ProfilesLaunchInputSchema,
} from "../src/profiles.js";
import { SocketHelloFrameSchema } from "../src/socket-protocol.js";

it.each(["default", "profile1", "profile-no-login"])("accepts profile %s", (name) => {
  expect(ProfileNameSchema.parse(name)).toBe(name);
});
it.each(["", "../default", "A", "a/b", " name", "a".repeat(49)])(
  "rejects profile %s", (name) => {
    expect(ProfileNameSchema.safeParse(name).success).toBe(false);
  },
);
it("exposes optional routing only on browser tools without weakening refinements", () => {
  for (const tool of TOOL_DEFINITIONS) {
    const schema = z.toJSONSchema(tool.inputSchema, { io: "input" });
    expect(schema.type).toBe("object");
    expect(schema.properties?.profile !== undefined).toBe(tool.name !== "profiles_list");
    expect((schema.required ?? []).includes("profile"))
      .toBe(tool.name === "profiles_launch");
  }
  const computer = TOOL_DEFINITIONS.find((tool) => tool.name === "computer")!;
  expect(computer.inputSchema.safeParse({ profile: "profile1", tabId: 1,
    action: "click" }).success).toBe(false);
});
it("requires an explicit launch name and a bounded startup timeout", () => {
  expect(ProfilesLaunchInputSchema.parse({ profile: "work" }))
    .toEqual({ profile: "work", timeoutMs: 10_000 });
  for (const input of [{}, { profile: "../work" },
    { profile: "work", timeoutMs: 0 }, { profile: "work", timeoutMs: 60_001 },
    { profile: "work", executable: "/bin/sh" }]) {
    expect(ProfilesLaunchInputSchema.safeParse(input).success).toBe(false);
  }
});
it("validates complete optional hello identity", () => {
  const base = { type: "hello", protocol_version: 1,
    bridge_version: "0.1.0", tool_defs_version: "0.16.0" };
  expect(SocketHelloFrameSchema.safeParse(base).success).toBe(true);
  expect(SocketHelloFrameSchema.safeParse({ ...base, profile: { name: "default" } })
    .success).toBe(false);
  expect(ProfileIdentitySchema.safeParse({ id: "not-a-uuid", name: "default",
    instanceId: "invalid" }).success).toBe(false);
});
