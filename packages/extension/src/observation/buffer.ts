export const OBSERVATION_CAPACITY = 500;
export const OUTPUT_LIMIT = 50_000;

export class ObservationBuffer<T> {
  public entries: readonly T[] = [];
  public dropped = 0;
  public invalidEvents = 0;

  public append(entry: T): void {
    const entries = [...this.entries, entry];
    this.dropped += Math.max(0, entries.length - OBSERVATION_CAPACITY);
    this.entries = entries.slice(-OBSERVATION_CAPACITY);
  }

  public updateLast(match: (entry: T) => boolean, fields: Partial<T>): T | undefined {
    const index = this.entries.reduce(
      (last, entry, position) => match(entry) ? position : last, -1,
    );
    if (index !== -1) {
      this.entries = this.entries.map((entry, position) =>
        position === index ? { ...entry, ...fields } : entry,
      );
      return this.entries[index];
    }
    return undefined;
  }

  public read(
    match: (entry: T) => boolean,
    limit: number,
    clear: boolean,
    project: (entry: T) => unknown = (entry) => entry,
    extra?: Record<string, unknown>,
  ): { content: string } {
    const matches = this.entries.filter(match);
    const recent = matches.slice(-limit);
    let start = 0;
    let content = this.format(recent.map(project), matches.length, extra);
    while (content.length > OUTPUT_LIMIT) {
      start += 1;
      content = this.format(recent.slice(start).map(project), matches.length, extra);
    }
    if (clear) {
      this.entries = [];
      this.dropped = 0;
      this.invalidEvents = 0;
    }
    return { content };
  }

  private format(
    entries: readonly unknown[], matched: number, extra?: Record<string, unknown>,
  ): string {
    return JSON.stringify({
      scope: "Tab main session; capture starts at first read, " +
        "history is not guaranteed. Kept across navigation until clear, " +
        "detach, close, or extension restart. External domain disable " +
        "interrupts capture until detach and a new read.",
      entries,
      dropped: this.dropped,
      invalidEvents: this.invalidEvents,
      omitted: matched - entries.length,
      ...extra,
    });
  }
}
