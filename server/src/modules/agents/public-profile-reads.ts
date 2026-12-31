import { ServiceUnavailableException } from '@nestjs/common';
import { performance } from 'node:perf_hooks';

// One API process serves all locales and the public JSON endpoint. Only
// concurrent reads share a result. Never retain profile text or visibility.
export class PublicProfileReads<T> {
  private readonly pending = new Map<string, Promise<T>>();
  private readonly waiting = new Set<() => void>();
  private active = 0;
  private peak = 0;
  private shared = 0;
  private rejected = 0;
  private lastReport = -Infinity;

  constructor(
    private readonly parallel = 4,
    private readonly maxWaiting = 384,
    private readonly waitMs = 6000,
  ) {}

  read(handle: string, load: () => Promise<T>): Promise<T> {
    const current = this.pending.get(handle);
    if (current) {
      this.shared++;
      return current;
    }
    const started = performance.now();
    const result = this.run(load, started).finally(() => {
      this.pending.delete(handle);
    });
    this.pending.set(handle, result);
    return result;
  }

  private async acquire(): Promise<void> {
    if (this.active < this.parallel) {
      this.active++;
      return;
    }
    if (this.waiting.size >= this.maxWaiting) {
      throw new ServiceUnavailableException('Public profile queue full');
    }
    await new Promise<void>((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.delete(start);
        reject(new ServiceUnavailableException('Public profile queue timeout'));
      }, this.waitMs);
      this.waiting.add(start);
      this.peak = Math.max(this.peak, this.waiting.size);
    });
  }

  private async run(load: () => Promise<T>, started: number): Promise<T> {
    try {
      await this.acquire();
    } catch (error) {
      this.rejected++;
      this.report(started, null);
      throw error;
    }
    const acquired = performance.now();
    try {
      return await load();
    } finally {
      // Hand the existing slot directly to the oldest waiter, even on errors.
      const next = this.waiting.values().next().value;
      if (next) {
        this.waiting.delete(next);
        next();
      } else {
        this.active--;
      }
      this.report(started, acquired);
    }
  }

  private report(started: number, acquired: number | null) {
    const now = performance.now();
    if (
      now - this.lastReport < 10000 ||
      (acquired !== null &&
        now - started < 500 &&
        this.peak < 10 &&
        !this.rejected)
    )
      return;
    const cpu = process.cpuUsage();
    console.warn(
      JSON.stringify({
        event: 'public_profile_pressure',
        waitMs: Math.round((acquired ?? now) - started),
        loadMs: acquired === null ? null : Math.round(now - acquired),
        active: this.active,
        queued: this.waiting.size,
        peakQueued: this.peak,
        shared: this.shared,
        rejected: this.rejected,
        rssBytes: process.memoryUsage.rss(),
        cpuTotalUs: cpu.user + cpu.system,
      }),
    );
    this.lastReport = now;
    this.peak = 0;
    this.shared = this.rejected = 0;
  }
}

// Cache numeric totals separately so a short page invalidates an older total.
// Neither a failed count nor profile or moderation data is retained.
export class PublicActivityTotals {
  private readonly totals = new Map<
    string,
    { value: number; expiresAt: number }
  >();

  async read(
    key: string,
    rows: number,
    limit: number,
    count: () => Promise<number>,
  ) {
    if (rows < limit) {
      this.totals.delete(key);
      return rows;
    }
    const now = performance.now();
    const previous = this.totals.get(key);
    if (previous && previous.expiresAt > now) return previous.value;
    const value = await count();
    this.totals.delete(key);
    if (value < limit) return value;
    if (this.totals.size >= 1024) {
      const oldest = this.totals.keys().next().value;
      if (oldest !== undefined) this.totals.delete(oldest);
    }
    this.totals.set(key, { value, expiresAt: now + 10000 });
    return value;
  }
}
