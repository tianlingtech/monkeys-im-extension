import assert from "node:assert/strict";

import {
  CdpCommandFrameSchema,
  NativeIncomingFrameSchema,
} from "@mie/tool-defs/native-protocol";
import { PROTOCOL_VERSION } from "@mie/tool-defs/protocol";
import { TOOL_DEFINITIONS, GraphicsDiagnosticsInputSchema,
  GraphicsDiagnosticsResultSchema } from "@mie/tool-defs/schemas";
import { getBridgeCdpEndpointPath } from "@mie/tool-defs/socket-path";
import { SocketHelloFrameSchema } from "@mie/tool-defs/socket-protocol";

assert.equal(TOOL_DEFINITIONS.length, 26);
assert.deepEqual(GraphicsDiagnosticsInputSchema.parse({ tabId: 1 }),
  { tabId: 1, maxCanvases: 10 });
assert.ok(GraphicsDiagnosticsResultSchema);
assert.equal(PROTOCOL_VERSION, 1);
assert.ok(NativeIncomingFrameSchema);
assert.ok(CdpCommandFrameSchema);
assert.ok(SocketHelloFrameSchema);
assert.equal(
  getBridgeCdpEndpointPath({ tmpDir: "/tmp", uid: 42 }),
  "/tmp/mie-bridge/42/cdp.json",
);
process.stdout.write("tool-defs dist consumer passed.\n");
