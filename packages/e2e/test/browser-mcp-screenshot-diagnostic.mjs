import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "../../../../mie-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport, getDefaultEnvironment }
  from "../../../../mie-mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import { startEnvironment, cleanEnvironment } from "../dist/environment.js";
import { exampleBuildIdentity } from "../dist/example-needs-runner.js";
import { startFollowupsFixture } from "../dist/followups-fixture.js";
import { enableNativeDiagnostics } from "../dist/followups-native.js";
import { diagnosticCdp, installCommandTrace }
  from "../dist/browser-failure-observer.js";

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const directory = resolve(`.e2e-test/runs/browser-failure-mcp-${stamp}`);
await mkdir(directory, {recursive:true});
await enableNativeDiagnostics();
const before = await exampleBuildIdentity();
await writeFile(`${directory}/build.json`, JSON.stringify(before,null,2));
const fixture = await startFollowupsFixture();
let state, client, transport, native;
const evidence = [], stderr = [];
let failure;

async function call(name, args = {}) {
  const start = Date.now();
  const result = await client.callTool({name,arguments:args},undefined,{timeout:30000});
  evidence.push({name,args,start,end:Date.now(),result:{...result,
    content:result.content.map(item=>item.type === "image"
      ? {type:"image",mimeType:item.mimeType,
        sha256:createHash("sha256").update(Buffer.from(item.data,"base64")).digest("hex")}
      : item)}});
  await writeFile(`${directory}/calls.json`,JSON.stringify(evidence,null,2));
  return result;
}
function unpack(result) {
  assert.notEqual(result.isError,true,JSON.stringify(result));
  return result.structuredContent ?? JSON.parse(result.content.find(c=>c.type==="text").text);
}

try {
  state = await startEnvironment();
  await writeFile(`${directory}/owned.json`,JSON.stringify(state,null,2));
  transport = new StdioClientTransport({command:process.execPath,
    args:[fileURLToPath(new URL("../../../../mie-mcp/dist/index.js",import.meta.url))],
    stderr:"pipe",env:{...getDefaultEnvironment(),MIE_BRIDGE_SOCKET:state.socketPath,
      TMPDIR:`${state.tempRoot}/tmp`,MIE_PROFILE_REGISTRY_DIR:`${directory}/registry`}});
  transport.stderr.on("data",chunk=>stderr.push(chunk.toString()));
  client = new Client({name:"mie-independent-screenshot",version:"1.0.0"});
  await client.connect(transport);
  unpack(await call("tabs_context",{includeClosed:true}));
  const {tabId} = unpack(await call("tabs_create",{url:fixture.origin,captureNetwork:true}));
  unpack(await call("wait_for",{tabId,state:"network_idle",idleMs:180,timeoutMs:2000}));
  unpack(await call("read_network_requests",{tabId}));
  unpack(await call("get_page_text",{tabId}));
  for (const instrumented of [false,true]) {
    let worker;
    if(instrumented) {
      native = await diagnosticCdp(state);
      worker = (await native.worker()).sessionId;
      await installCommandTrace(native,worker);
      evidence.push({afterFirstTabState:await native.evaluate(worker,
        `chrome.tabs.get(${tabId}).then(async tab=>({tab,
          window:await chrome.windows.get(tab.windowId)}))`)});
    }
    const result = await call("computer",{tabId,action:"screenshot"});
    const image = result.content.find(item=>item.type==="image");
    if(image) await writeFile(`${directory}/mcp-${instrumented}.png`,
      Buffer.from(image.data,"base64"));
    process.stdout.write(`MCP screenshot instrumented=${instrumented}: `
      + `${result.isError ? "FAIL" : "PASS"}\n`);
    if(worker) {
      evidence.push({commands:await native.evaluate(worker,"diagnosticCommands")});
      await writeFile(`${directory}/native.json`,JSON.stringify(native.trace,null,2));
    }
  }
  unpack(await call("tabs_close",{tabIds:[tabId]}));
} catch(error) {
  failure=error.stack??String(error);process.exitCode=1;
} finally {
  native?.close();
  try {if(client) await client.close();else if(transport) await transport.close();}
  finally {
    try {
      if(state) await copyFile(`${state.tempRoot}/chrome.log`,`${directory}/chrome.log`);
    } finally {
      try {if(state) await cleanEnvironment(state);}
      finally {await fixture.close();}
    }
  }
  await writeFile(`${directory}/calls.json`,JSON.stringify(evidence,null,2));
  await writeFile(`${directory}/stderr.log`,stderr.join(""));
  const freshness=JSON.stringify(before)===JSON.stringify(await exampleBuildIdentity());
  if(!freshness) process.exitCode=1;
  await writeFile(`${directory}/manifest.json`,JSON.stringify({failure,freshness,
    cleanup:state?"PASS":"NOT_OWNED",diagnosticComplete:!failure&&freshness},null,2));
  process.stdout.write(`Evidence: ${directory}\n${failure??"Diagnosis recorded."}\n`);
}
