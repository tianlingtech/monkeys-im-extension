import { afterEach, describe, expect, it, vi } from "vitest";

import { HeartbeatWatchdog } from "../src/heartbeat.js";

describe("heartbeat watchdog after suspension", () => {
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("allows queued heartbeats to arrive after a long suspension", () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const watchdog = new HeartbeatWatchdog(60_000, onTimeout);
    watchdog.start();
    vi.advanceTimersByTime(15_000);
    watchdog.beat();

    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(5_000);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(15_000);
    watchdog.beat();
    vi.advanceTimersByTime(55_000);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    expect(onTimeout).toHaveBeenCalledOnce();
  });

  it("still expires if heartbeats do not return after resuming", () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const watchdog = new HeartbeatWatchdog(60_000, onTimeout);
    watchdog.start();

    vi.setSystemTime(Date.now() + 3_600_000);
    vi.advanceTimersByTime(5_000);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(59_999);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledOnce();
  });

  it("handles a short suspension near the heartbeat deadline", () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const watchdog = new HeartbeatWatchdog(60_000, onTimeout);
    watchdog.start();
    vi.advanceTimersByTime(50_000);

    vi.setSystemTime(Date.now() + 20_000);
    vi.advanceTimersByTime(5_000);
    expect(onTimeout).not.toHaveBeenCalled();
    watchdog.beat();
    vi.advanceTimersByTime(60_000);
    expect(onTimeout).toHaveBeenCalledOnce();
  });

  it("does not postpone failure indefinitely after a clock rollback", () => {
    vi.useFakeTimers();
    const onTimeout = vi.fn();
    const watchdog = new HeartbeatWatchdog(60_000, onTimeout);
    watchdog.start();

    vi.setSystemTime(Date.now() - 3_600_000);
    vi.advanceTimersByTime(5_000);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(onTimeout).toHaveBeenCalledOnce();
  });
});
