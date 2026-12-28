// Per process. Transfer a released slot directly to the oldest waiting request.
// A full or expired queue returns undefined without starting the work.
export class WorkQueue {
  private active = 0;
  private waiting = new Set<() => void>();
  constructor(
    private slots: number,
    private capacity: number,
    private waitMs: number,
  ) {}

  async run<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (this.active < this.slots) this.active++;
    else {
      if (this.waiting.size >= this.capacity) return;
      const admitted = await new Promise<boolean>((resolve) => {
        const start = () => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          this.waiting.delete(start);
          resolve(false);
        }, this.waitMs);
        this.waiting.add(start);
      });
      if (!admitted) return;
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.values().next().value;
      if (next) {
        this.waiting.delete(next);
        next();
      } else this.active--;
    }
  }
}
