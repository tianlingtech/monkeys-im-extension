import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import { cleanEnvironment, startEnvironment, type EnvironmentState }
  from "./environment.js";
import { exampleBuildIdentity } from "./example-needs-runner.js";
import { enableNativeDiagnostics } from "./followups-native.js";
import { startFollowupsFixture } from "./followups-fixture.js";
import { diagnosticCdp, writeDiagnosticTrace } from "./browser-failure-observer.js";
import { diagnoseReload, diagnoseRelayReload } from "./browser-reload-diagnostic.js";
import { diagnoseScreenshots } from "./browser-screenshot-diagnostic.js";
import type { WindowlessCdp } from "./windowless-cdp.js";
import { diagnoseDeveloperPrefs } from "./browser-developer-prefs-diagnostic.js";

async function main() {
  const mode = z.enum(["runtime", "ui", "relay", "screenshot", "prefs"])
    .parse(process.argv[2]);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const directory = `.e2e-test/runs/browser-failure-${mode}-${stamp}`;
  await mkdir(directory, { recursive: true });
  await enableNativeDiagnostics();
  const before = await exampleBuildIdentity();
  await writeFile(`${directory}/build.json`, JSON.stringify(before, null, 2));
  const fixture = await startFollowupsFixture();
  let state: EnvironmentState | undefined;
  let cdp: WindowlessCdp | undefined;
  let failure: string | undefined;
  try {
    state = await startEnvironment();
    await writeFile(`${directory}/owned.json`, JSON.stringify(state, null, 2));
    cdp = await diagnosticCdp(state);
    if (mode === "screenshot") {
      await diagnoseScreenshots(cdp, state, directory, fixture.origin);
    } else if (mode === "relay") await diagnoseRelayReload(cdp,state,directory);
    else if (mode === "prefs") await diagnoseDeveloperPrefs(cdp,state,directory);
    else await diagnoseReload(cdp, state, directory, mode);
  } catch (error) {
    failure = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
  } finally {
    try {
      if (cdp) await writeDiagnosticTrace(cdp, directory);
      if (state) await copyFile(`${state.tempRoot}/chrome.log`, `${directory}/chrome.log`);
    } finally {
      cdp?.close();
      try { if (state) await cleanEnvironment(state); }
      finally { await fixture.close(); }
    }
    const freshness = JSON.stringify(before) === JSON.stringify(await exampleBuildIdentity());
    if (!freshness) process.exitCode = 1;
    await writeFile(`${directory}/manifest.json`, JSON.stringify({ mode, failure,
      freshness, cleanup: state ? "PASS" : "NOT_OWNED",
      diagnosticComplete: !failure && freshness,
    }, null, 2));
    process.stdout.write(`Evidence: ${directory}\n${failure ?? "Diagnosis recorded."}\n`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
