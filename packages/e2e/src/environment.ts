import { closeSync, constants, openSync } from "node:fs";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

import {
  getBridgeCdpEndpointPath,
  getBridgeSocketPath,
} from "@mie/tool-defs/socket-path";
import {
  Browser,
  computeExecutablePath,
  detectBrowserPlatform,
  install,
} from "@puppeteer/browsers";
import { z } from "zod";

import { launchBackgroundChrome } from "./background-chrome.js";
import { SocketClient } from "./socket-client.js";
import { assertSameEnvironment } from "./environment-ownership.js";
import { enableProfileDeveloperMode } from "./environment-developer-mode.js";

const execFileAsync = promisify(execFile);
const EXTENSION_ID = "lbgaeeehmhdbijkgjbeibnnbfonaafde";
const OWNER_FILE = ".mie-e2e-owner";
const CHROME_BUILD_ID = "152.0.7977.82";

const EnvironmentStateSchema = z.object({
  cdpEndpointPath: z.string().refine(path.isAbsolute),
  chromePath: z.string().refine(path.isAbsolute),
  ownerToken: z.uuid(),
  pid: z.number().int().positive(),
  profileDirectory: z.string().refine(path.isAbsolute),
  socketPath: z.string().refine(path.isAbsolute),
  tempRoot: z.string().refine(path.isAbsolute),
});

const CdpEndpointSchema = z.object({
  httpEndpoint: z.url(),
  port: z.number().int().min(1).max(65_535),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  wsEndpoint: z.url(),
});

export type EnvironmentState = z.infer<typeof EnvironmentStateSchema>;
export type CdpEndpoint = z.infer<typeof CdpEndpointSchema>;

interface EnvironmentLayout {
  chromeLogPath: string;
  extensionDirectory: string;
  ownerToken: string;
  profileDirectory: string;
  tempDirectory: string;
  tempHome: string;
  tempRoot: string;
}

const packageDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const repositoryRoot = path.resolve(packageDirectory, "../..");
const defaultStateFile = path.join(packageDirectory, ".state", "environment.json");
const StateFileSchema = z.string().refine(path.isAbsolute);

export async function startEnvironment(
  stateFile: string = defaultStateFile,
): Promise<EnvironmentState> {
  StateFileSchema.parse(stateFile);
  await assertNoLiveEnvironment(stateFile);
  const chromePath = await findChrome();
  const layout = await prepareLayout();
  let state: EnvironmentState | undefined;
  try {
    const pid = await launchChrome(chromePath, layout);
    const socketPath = getBridgeSocketPath({
      tmpDir: layout.tempDirectory,
      uid: process.getuid?.() ?? os.userInfo().uid,
    });
    const cdpEndpointPath = getBridgeCdpEndpointPath({
      tmpDir: layout.tempDirectory,
      uid: process.getuid?.() ?? os.userInfo().uid,
    });
    state = EnvironmentStateSchema.parse({
      cdpEndpointPath,
      chromePath,
      ownerToken: layout.ownerToken,
      pid,
      profileDirectory: layout.profileDirectory,
      socketPath,
      tempRoot: layout.tempRoot,
    });
    await persistState(state, stateFile);
    await enableProfileDeveloperMode(state.profileDirectory);
    await waitForBridge(socketPath, 30_000);
    await waitForCdpEndpoint(cdpEndpointPath, 30_000);
    return state;
  } catch (error) {
    if (state) {
      await preserveChromeLog(layout.chromeLogPath);
      await cleanEnvironment(state, stateFile);
    } else {
      await rm(layout.tempRoot, { recursive: true, force: true });
    }
    throw error;
  }
}

async function prepareLayout(): Promise<EnvironmentLayout> {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), "mie-e2e-"));
  const ownerToken = randomUUID();
  const profileDirectory = path.join(tempRoot, "profile");
  const tempHome = path.join(tempRoot, "home");
  const tempDirectory = path.join(tempRoot, "tmp");
  const chromeLogPath = path.join(tempRoot, "chrome.log");
  const nativeManifestDirectory = path.join(
    profileDirectory,
    "NativeMessagingHosts",
  );
  const extensionDirectory = path.join(repositoryRoot, "packages", "extension", "dist");
  try {
    await Promise.all([
      mkdir(path.join(profileDirectory, "Default"), {
        recursive: true, mode: 0o700,
      }),
      mkdir(tempDirectory, { recursive: true, mode: 0o700 }),
      writeFile(path.join(tempRoot, OWNER_FILE), `${ownerToken}\n`, {
        mode: 0o600,
      }),
    ]);
    const preferencesPath = path.join(profileDirectory, "Default", "Preferences");
    await writeFile(preferencesPath, JSON.stringify({
      download: {
        default_directory: path.join(tempRoot, "downloads"),
        prompt_for_download: false,
      },
    }), { mode: 0o600 });
    await installNativeManifest(tempRoot, nativeManifestDirectory);
    await access(path.join(extensionDirectory, "manifest.json"), constants.R_OK);
    return {
      chromeLogPath,
      extensionDirectory,
      ownerToken,
      profileDirectory,
      tempDirectory,
      tempHome,
      tempRoot,
    };
  } catch (error) {
    await rm(tempRoot, { recursive: true, force: true });
    throw error;
  }
}

async function launchChrome(
  chromePath: string, layout: EnvironmentLayout,
): Promise<number> {
  closeSync(openSync(layout.chromeLogPath, "a", 0o600));
  return await launchBackgroundChrome({
    chromePath,
    args: [
      `--user-data-dir=${layout.profileDirectory}`,
      `--load-extension=${layout.extensionDirectory}`,
      `--disable-extensions-except=${layout.extensionDirectory}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-sync",
      "--disable-background-networking",
      "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable",
      "--use-mock-keychain",
      "--allow-file-access-from-files",
      "--silent-debugger-extension-api",
      "--remote-debugging-port=0",
      "--enable-logging=stderr",
      "--v=0",
      "--window-size=1280,800",
      "about:blank",
    ],
    env: { HOME: layout.tempHome, TMPDIR: layout.tempDirectory },
    logPath: layout.chromeLogPath,
  });
}

async function preserveChromeLog(chromeLogPath: string): Promise<void> {
  const artifactsDirectory = path.join(packageDirectory, "artifacts");
  await mkdir(artifactsDirectory, { recursive: true, mode: 0o700 });
  try {
    await copyFile(chromeLogPath, path.join(artifactsDirectory, "last-chrome.log"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

export async function cleanEnvironment(
  expected?: EnvironmentState,
  stateFile: string = defaultStateFile,
): Promise<void> {
  StateFileSchema.parse(stateFile);
  const state = await readState(stateFile);
  if (!state) {
    return;
  }
  if (expected) assertSameEnvironment(expected, state);
  await verifyOwnership(state);
  if (await isOwnedChromeProcess(state)) {
    process.kill(state.pid, "SIGTERM");
    if (!(await waitForExit(state.pid, 5_000))) {
      if (!(await isOwnedChromeProcess(state))) {
        throw new Error("Chrome pid changed ownership during cleanup.");
      }
      process.kill(state.pid, "SIGKILL");
      if (!(await waitForExit(state.pid, 5_000))) {
        throw new Error(`Owned Chrome process ${state.pid} did not exit.`);
      }
    }
  }
  await preserveChromeLog(path.join(state.tempRoot, "chrome.log"));
  await rm(state.tempRoot, { recursive: true, force: true });
  const finalState = await readState(stateFile);
  if (finalState) {
    assertSameEnvironment(state, finalState);
    if (state.pid !== finalState.pid) {
      throw new Error("E2E process changed during cleanup; state preserved.");
    }
    await rm(stateFile, { force: true });
  }
}

export async function readEnvironmentState(
  stateFile: string = defaultStateFile,
): Promise<EnvironmentState | undefined> {
  StateFileSchema.parse(stateFile);
  return await readState(stateFile);
}

export async function readCdpEndpoint(
  endpointPath: string,
): Promise<CdpEndpoint> {
  return CdpEndpointSchema.parse(
    JSON.parse(await readFile(endpointPath, "utf8")),
  );
}

async function findChrome(): Promise<string> {
  if (process.env.CHROME_BIN) {
    try {
      await access(process.env.CHROME_BIN, constants.X_OK);
      return process.env.CHROME_BIN;
    } catch (error) {
      throw new Error("CHROME_BIN is not executable.", { cause: error });
    }
  }
  const platform = detectBrowserPlatform();
  if (!platform) {
    throw new Error("The current platform is not supported by Chrome for Testing.");
  }
  const cacheDirectory = path.join(packageDirectory, ".cache", "chrome");
  const options = {
    browser: Browser.CHROME,
    buildId: CHROME_BUILD_ID,
    cacheDir: cacheDirectory,
    platform,
  };
  process.stderr.write(`Preparing Chrome for Testing ${CHROME_BUILD_ID}.\n`);
  const executablePath = computeExecutablePath(options);
  try {
    await access(executablePath, constants.X_OK);
    return executablePath;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error("Cached Chrome for Testing is not executable.", { cause: error });
    }
  }
  const installed = await install(options);
  return installed.executablePath;
}

async function installNativeManifest(
  tempRoot: string,
  targetDirectory: string,
): Promise<void> {
  const installer = path.join(
    repositoryRoot,
    "packages",
    "bridge",
    "scripts",
    "install-native-host.mjs",
  );
  const runtimeDirectory = path.join(tempRoot, "native-host");
  await execFileAsync(process.execPath, [
    installer,
    `--extension-id=${EXTENSION_ID}`,
    `--target-dir=${targetDirectory}`,
    `--runtime-dir=${runtimeDirectory}`,
    `--state-file=${path.join(tempRoot, "native-host-state.json")}`,
  ]);
}

async function waitForBridge(socketPath: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const client = await SocketClient.connect(socketPath);
      client.close();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`Bridge socket did not become ready: ${detail}`);
}

async function waitForCdpEndpoint(
  endpointPath: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await readCdpEndpoint(endpointPath);
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(`CDP endpoint file did not become ready: ${detail}`);
}

async function persistState(
  state: EnvironmentState,
  stateFile: string,
): Promise<void> {
  await mkdir(path.dirname(stateFile), { recursive: true, mode: 0o700 });
  await writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

async function readState(stateFile: string): Promise<EnvironmentState | undefined> {
  try {
    return EnvironmentStateSchema.parse(JSON.parse(await readFile(stateFile, "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function assertNoLiveEnvironment(stateFile: string): Promise<void> {
  const state = await readState(stateFile);
  if (!state) {
    return;
  }
  if (await isOwnedChromeProcess(state)) {
    throw new Error(`An e2e Chrome process is already running at pid ${state.pid}.`);
  }
  await verifyOwnership(state);
  await rm(state.tempRoot, { recursive: true, force: true });
  await rm(stateFile, { force: true });
}

async function verifyOwnership(state: EnvironmentState): Promise<void> {
  const parent = path.dirname(state.tempRoot);
  if (parent !== os.tmpdir() || !path.basename(state.tempRoot).startsWith("mie-e2e-")) {
    throw new Error(`Refusing to clean an unexpected temp root: ${state.tempRoot}`);
  }
  const token = (await readFile(path.join(state.tempRoot, OWNER_FILE), "utf8")).trim();
  if (token !== state.ownerToken) {
    throw new Error("E2E ownership token does not match.");
  }
}

async function isOwnedChromeProcess(state: EnvironmentState): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("ps", [
      "-p",
      String(state.pid),
      "-o",
      "command=",
    ]);
    return stdout.includes(`--user-data-dir=${state.profileDirectory}`);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException & { code?: number }).code;
    if (code === 1) {
      return false;
    }
    throw error;
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        return true;
      }
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
