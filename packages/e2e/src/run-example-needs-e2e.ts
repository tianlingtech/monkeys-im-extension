import { runExampleNeedsCases } from "./example-needs-runner.js";
import { scriptCases } from "./example-needs-script-cases.js";
import { observationCases } from "./example-needs-observation-cases.js";
import { visualCases } from "./example-needs-visual-cases.js";
import { sessionCases } from "./example-needs-session-cases.js";
import { profileCases } from "./example-needs-profile-cases.js";

const cases = [...scriptCases, ...observationCases, ...visualCases,
  ...sessionCases, ...profileCases];

if (!process.argv.includes("--frozen-build")) {
  throw new Error("Acceptance requires the coordinator's frozen-build notice.");
}

const only = process.argv.find(arg => arg.startsWith("--only="))?.slice(7).split(",");
const selected = only ? cases.filter(test => only.includes(test.name)) : cases;
runExampleNeedsCases(selected).catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
