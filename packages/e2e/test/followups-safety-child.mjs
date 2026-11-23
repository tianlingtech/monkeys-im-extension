import { registerHooks } from "node:module";

const scenario = process.argv[2];
globalThis.safety = { scenario, starts: 0, connections: 0, fixtures: 0,
  fixtureCloses: 0, cleanups: [], manifests: [], buildReads: 0, current: undefined,
  audit: [], contextReads: 0 };
const environment = `
import { assertSameEnvironment } from './environment-ownership.js';
const s = globalThis.safety;
export async function startEnvironment() {
  s.starts++;
  if (s.scenario === 'start-rejected') throw new Error('Another owner is active');
  s.current = { pid: s.starts, ownerToken: 'test-owner', tempRoot: '/synthetic',
    profileDirectory: '/synthetic/profile', socketPath: '/synthetic/socket',
    cdpEndpointPath: '/synthetic/cdp', chromePath: '/synthetic/chrome' };
  s.audit = [];
  return {...s.current};
}
export async function cleanEnvironment(expected) {
  if (!expected) throw new Error('UNGUARDED CLEANUP');
  if (s.scenario === 'state-replaced') s.current.ownerToken = 'other-owner';
  assertSameEnvironment(expected, s.current);
  s.cleanups.push({expectedPid: expected.pid, actualPid: s.current.pid});
  s.current = undefined;
}
export async function readCdpEndpoint() { return {wsEndpoint:'ws://synthetic'}; }
`;
const client = `
export async function exampleClient() {
  const s = globalThis.safety;
  s.connections++;
  if (s.scenario === 'isolated-connect' && s.connections === 2) {
    throw new Error('Synthetic connection failure');
  }
  return { close() {}, async request(tool) {
    if(tool === 'tabs_create') return {tabId:7};
    if(tool === 'tabs_close') {s.audit=[{auditId:'kept'}];return {};}
    if(tool === 'tabs_context') {
      s.contextReads++;
      return {tabs:[], closedTabs: s.scenario === 'audit-loss' && s.contextReads>1
        ? [] : s.audit};
    }
    if(tool === 'computer') return {base64:'',mimeType:'image/png'};
    if(tool === 'wait_for') return {content:JSON.stringify({matched:true,
      timedOut:false,elapsedMs:200,actual:{}})};
    return {};
  }};
}
`;
const native = `
export class WindowlessCdp {
  trace=[{message:{params:{versions:[{versionId:'2',runningStatus:'running',
    scriptURL:'chrome-extension://lbgaeeehmhdbijkgjbeibnnbfonaafde/background.js'}]}}}];
  static async connect() {return new WindowlessCdp();}
  async send(method) {
    if(globalThis.safety.scenario==='infrastructure' && method==='ServiceWorker.enable') {
      const error=new Error('Synthetic refused connection');error.code='ECONNREFUSED';
      throw error;
    }
    return {targetId:'target',sessionId:'session'};
  }
  async evaluate() {return {};}
  close() {}
}
`;
const cases = name => `export function ${name}() {return [{
  name:'network-navigation-cancels',async run() {
    if(globalThis.safety.scenario==='navigation-fail') throw new Error('Bad result');
  }
}];}`;
const sources = {
  "environment.js": environment,
  "example-needs-client.js": client,
  "windowless-cdp.js": native,
  "example-needs-runner.js": `export async function exampleBuildIdentity() {
    const s=globalThis.safety;s.buildReads++;
    return {hash:s.scenario.endsWith('freshness') && s.buildReads>1?'changed':'same'};
  }`,
  "followups-native.js": `export async function enableNativeDiagnostics() {}
    export async function nativeReloadEvidence() {}`,
  "followups-restart.js": `export async function restartOwned(state) {
    globalThis.safety.current={...state,pid:99};
    if(globalThis.safety.scenario==='restart-failed') throw new Error('Restart failed');
    globalThis.safety.audit=[];
    return {...globalThis.safety.current};
  }`,
  "followups-fixture.js": `export async function startFollowupsFixture() {
    const s=globalThis.safety;s.fixtures++;
    if(s.scenario==='second-fixture' && s.fixtures===2) throw new Error('Listen failed');
    return {origin:'http://synthetic',audit:()=>[],close:async()=>{s.fixtureCloses++;}};
  }`,
  "focus-observer.js": `export class FocusObserver {
    trace=[];static async connect(){return new FocusObserver();}
    async prepare(){} async evaluate(){
      if(globalThis.safety.scenario==='navigation-evidence') {
        throw new Error('Evidence read failed');
      }
      return [];
    } close(){}
  }`,
  "followups-network-cases.js": cases("followupsNetworkCases"),
  "followups-frame-cases.js": cases("followupsFrameCases"),
  "followups-hash-cases.js": cases("followupsHashCases"),
  "followups-audit-cases.js": cases("followupsAuditCases")
    + "export async function auditReload() {}",
};
if (scenario === "real-cleanup-guard") delete sources["environment.js"];
registerHooks({ resolve(specifier, context, nextResolve) {
  if (scenario === "real-cleanup-guard" && specifier === "@puppeteer/browsers") {
    return {url:"mock:puppeteer",shortCircuit:true};
  }
  return nextResolve(specifier, context);
}, load(url, context, nextLoad) {
  if(url === "mock:puppeteer") return {format:"module",shortCircuit:true,
    source:`export const Browser={}; export function computeExecutablePath(){}
      export function detectBrowserPlatform(){} export function install(){}`};
  if (url === "node:fs/promises") return {format:"module", shortCircuit:true,
    source:`export async function mkdir(){} export async function copyFile(){}
    export async function access(){} export async function mkdtemp(){}
    export async function rm(){throw new Error('UNEXPECTED MUTATION');}
    export async function readFile(path){
      if(globalThis.safety.scenario==='real-cleanup-guard') {
        if(!path.endsWith('/.state/environment.json')) throw new Error('WRONG FILE');
        return JSON.stringify({ownerToken:'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
          tempRoot:'/other',profileDirectory:'/other/profile',pid:99,
          socketPath:'/other/socket',cdpEndpointPath:'/other/cdp',chromePath:'/chrome'});
      }
      return '1234\\n/devtools/browser/synthetic';
    }
    export async function writeFile(path,data){
      if(path.endsWith('/manifest.json')) globalThis.safety.manifests.push(JSON.parse(data));
    }`};
  const filename = url.split("/").at(-1);
  if(url.includes("/e2e/dist/") && sources[filename]) {
    return {format:"module",shortCircuit:true,source:sources[filename]};
  }
  return nextLoad(url, context);
}});
process.on("exit", () => process.stdout.write(
  `SAFETY_RESULT=${JSON.stringify(globalThis.safety)}\n`));
const target = process.argv[3];
process.argv.push("--frozen-build");
const module = await import(`../dist/${target}.js`);
if (scenario === "real-cleanup-guard") {
  try {
    await module.cleanEnvironment({ownerToken:"bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb",
      tempRoot:"/mine",profileDirectory:"/mine/profile",pid:1,socketPath:"/mine/socket",
      cdpEndpointPath:"/mine/cdp",chromePath:"/chrome"});
    throw new Error("Guard did not reject another owner");
  } catch (error) {
    globalThis.safety.guardError = String(error);
    process.exitCode = 1;
  }
}
