import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PID_TIMEOUT_MS = 15_000;

export interface BackgroundChromeOptions {
  chromePath: string;
  args: string[];
  env: Record<string, string>;
  logPath: string;
}

// Launching the binary directly makes macOS activate the browser; `open -g`
// keeps the user's frontmost app while tests run.
export async function launchBackgroundChrome(
  options: BackgroundChromeOptions,
): Promise<number> {
  const userDataDir = options.args.find((arg) => arg.startsWith("--user-data-dir="));
  if (!userDataDir) {
    throw new Error("Background Chrome launch requires --user-data-dir.");
  }
  await execFileAsync("open", [
    "-g", "-n", "-a", appBundle(options.chromePath),
    "--stdout", options.logPath, "--stderr", options.logPath,
    ...Object.entries(options.env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
    "--args", ...options.args,
  ]);
  try {
    return await waitForMainPid(await realpath(options.chromePath), userDataDir);
  } catch (error) {
    await killOwned(userDataDir);
    throw error;
  }
}

function appBundle(chromePath: string): string {
  const macosDirectory = path.dirname(chromePath);
  if (!macosDirectory.endsWith(".app/Contents/MacOS")) {
    throw new Error(`Chrome path is not inside a macOS app bundle: ${chromePath}`);
  }
  return path.dirname(path.dirname(macosDirectory));
}

async function waitForMainPid(chromePath: string, userDataDir: string): Promise<number> {
  const deadline = Date.now() + PID_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const pids = (await ownedProcesses(userDataDir))
      .filter(({ command }) => command.startsWith(`${chromePath} `))
      .map(({ pid }) => pid);
    if (pids.length > 1) {
      throw new Error(`Multiple Chrome processes use ${userDataDir}.`);
    }
    if (pids.length === 1) return pids[0]!;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Chrome with ${userDataDir} did not start in ${PID_TIMEOUT_MS}ms.`);
}

// Callers own the user data dir and stop any previous browser before launch,
// so every process using it belongs to this launch.
async function ownedProcesses(
  userDataDir: string,
): Promise<Array<{ pid: number; command: string }>> {
  const { stdout } = await execFileAsync("ps", ["-axo", "pid=,command="]);
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s(.*)$/.exec(line);
    if (!match || !match[2]!.split(" ").includes(userDataDir)) return [];
    return [{ pid: Number(match[1]), command: match[2]! }];
  });
}

async function killOwned(userDataDir: string): Promise<void> {
  for (const { pid } of await ownedProcesses(userDataDir)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
}
