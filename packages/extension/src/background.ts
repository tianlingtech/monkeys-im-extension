import { NativeBridgeClient } from "./native-client.js";
import { startChatRuntime } from "./chat/runtime.js";

startChatRuntime();

const client = new NativeBridgeClient();

client.start().catch((error: unknown) => {
  console.error("Extension startup failed.", error);
});
