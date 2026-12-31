/** Thrown by {@link WorkSlots.run} when no slot came free within the time the caller was ready to wait. */
export class NoFreeSlotError extends Error {
  constructor() {
    super('No free slot');
    this.name = 'NoFreeSlotError';
  }
}

/**
 * Lets at most `size` pieces of work run at once in this process. The others wait in the order they came.
 *
 * For work that holds much memory: the limit is what bounds the total. Do not wait for a slot while
 * holding a database connection when the work itself needs one, or the two can wait for each other.
 */
export class WorkSlots {
  private free: number;
  private readonly waiting: (() => void)[] = [];

  constructor(size: number) {
    this.free = size;
  }

  /** Runs `work` when a slot is free. With `maxWaitMs`, gives up after that time with NoFreeSlotError. */
  public async run<R>(work: () => Promise<R>, maxWaitMs?: number): Promise<R> {
    await this.take(maxWaitMs);
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }

  private take(maxWaitMs?: number): Promise<void> {
    if (this.free > 0) {
      this.free--;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      if (maxWaitMs === undefined) {
        this.waiting.push(resolve);
        return;
      }
      const start = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(new NoFreeSlotError());
      }, maxWaitMs);
      this.waiting.push(start);
    });
  }
}
