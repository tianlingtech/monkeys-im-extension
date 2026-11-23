import {
  ProfileRegisterFrameSchema, type ProfileConfig,
} from "@mie/tool-defs/profiles";
import type { NativeTransport } from "./native-messaging.js";

export async function waitForProfile(transport: NativeTransport): Promise<ProfileConfig> {
  return await new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      transport.off("message", onMessage);
      transport.off("disconnect", onDisconnect);
    };
    const onDisconnect = () => {
      cleanup();
      reject(new Error("Native link closed before profile registration."));
    };
    const onMessage = (raw: unknown) => {
      if ((raw as { type?: unknown })?.type !== "profile_register") return;
      const result = ProfileRegisterFrameSchema.safeParse(raw);
      cleanup();
      if (result.success) resolve(result.data.profile);
      else reject(new Error("Invalid profile registration."));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Profile registration timed out."));
    }, 5000);
    transport.on("message", onMessage);
    transport.once("disconnect", onDisconnect);
  });
}
