export class TestInfrastructureUnavailable extends Error {}

export function failureStatus(error: unknown): "BLOCKED" | "FAIL" {
  if (error instanceof TestInfrastructureUnavailable) return "BLOCKED";
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (["ECONNREFUSED", "ECONNRESET", "ENOENT"].includes(code ?? "")) {
    return "BLOCKED";
  }
  if (error instanceof Error &&
    /^'ServiceWorker\.(enable|stopWorker)' wasn't found$/.test(error.message)) {
    return "BLOCKED";
  }
  return "FAIL";
}
