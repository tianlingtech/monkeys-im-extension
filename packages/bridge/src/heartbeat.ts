export class HeartbeatWatchdog {
  private lastHeartbeat = Date.now();
  private lastCheck = this.lastHeartbeat;
  private timer: NodeJS.Timeout | undefined;
  private expired = false;

  public constructor(
    private readonly timeoutMs: number,
    private readonly onTimeout: () => void,
  ) {}

  public start(): void {
    if (this.timer) {
      return;
    }
    const intervalMs = Math.min(5_000, Math.max(100, this.timeoutMs / 4));
    this.beat();
    this.lastCheck = this.lastHeartbeat;
    this.timer = setInterval(() => this.check(intervalMs), intervalMs);
    this.timer.unref();
  }

  public beat(): void {
    this.lastHeartbeat = Date.now();
    this.expired = false;
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private check(intervalMs: number): void {
    const now = Date.now();
    const elapsed = now - this.lastCheck;
    this.lastCheck = now;
    if (this.expired) {
      return;
    }
    if (elapsed > intervalMs * 2 || elapsed < 0) {
      // Give the extension time to resume after the watchdog itself was paused.
      this.lastHeartbeat = now;
      return;
    }
    if (now - this.lastHeartbeat < this.timeoutMs) {
      return;
    }
    this.expired = true;
    this.onTimeout();
  }
}
