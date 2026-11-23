export class RelaySubscription {
  private nextId = 0;
  private committedId = 0;
  private enabled = false;
  private readonly pending = new Map<number, boolean>();

  public accepts(): boolean {
    const latest = [...this.pending.entries()].at(-1);
    return this.enabled || Boolean(latest && latest[0] > this.committedId && latest[1]);
  }

  public begin(enabled: boolean): (succeeded: boolean) => boolean {
    const id = ++this.nextId;
    this.pending.set(id, enabled);
    return (succeeded) => {
      this.pending.delete(id);
      if (succeeded && id > this.committedId) {
        this.committedId = id;
        this.enabled = enabled;
        return true;
      }
      return false;
    };
  }
}
