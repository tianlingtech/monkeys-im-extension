export async function captureBeforeNavigation(
  tabId: number, input: { captureNetwork?: boolean; captureConsole?: boolean },
): Promise<void> {
  if (!input.captureNetwork && !input.captureConsole) return;
  const { observationCollector } = await import("../observation/collector.js");
  if (input.captureNetwork) await observationCollector.observe(tabId, "network");
  if (input.captureConsole) await observationCollector.observe(tabId, "console");
}
