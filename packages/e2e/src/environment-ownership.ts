import type { EnvironmentState } from "./environment.js";

export function assertSameEnvironment(expected: EnvironmentState,
  actual: EnvironmentState) {
  const keys = ["ownerToken", "tempRoot", "profileDirectory", "socketPath",
    "cdpEndpointPath", "chromePath"] as const;
  if (keys.some(key => expected[key] !== actual[key])) {
    throw new Error("Refusing cleanup of a different E2E environment.");
  }
}
