/**
 * Runs work that belongs to one key one at a time, and lets callers that arrive meanwhile share a run.
 *
 * A caller gets the result of a run that STARTED after it asked, so the run has seen everything the
 * caller stored before. While one run is going, all callers for its key wait together for the next one:
 * however many arrive, there are at most two runs, and the waiting costs no database connection.
 *
 * It holds within one process. Work that must not overlap between processes needs a database lock too.
 */
export class OneAtATime<R> {
  private readonly running = new Map<string, Promise<unknown>>();
  private readonly next = new Map<string, Promise<R>>();

  public run(key: string, work: () => Promise<R>): Promise<R> {
    const waiting = this.next.get(key);
    if (waiting) return waiting;

    const current = this.running.get(key);
    if (!current) return this.start(key, work);

    const follow = current
      .catch(() => undefined) // its own callers get the error
      .then(() => {
        this.next.delete(key);
        return this.start(key, work);
      });
    this.next.set(key, follow);
    return follow;
  }

  private start(key: string, work: () => Promise<R>): Promise<R> {
    const run = work().finally(() => {
      if (this.running.get(key) === run) this.running.delete(key);
    });
    this.running.set(key, run);
    return run;
  }
}
