export interface ProviderBackoffSnapshot {
  backoffUntil: string | null;
  last429At: string | null;
}

// Track only provider-directed 429 backoff; this class does not meter or reserve requests.
export class ProviderBackoff {
  private backoffUntil = 0;
  private last429At: number | null = null;
  private nextRequestAt = 0;
  private requestQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly minimumIntervalMs = 0,
  ) {}

  async wait(): Promise<void> {
    const previous = this.requestQueue;
    let release!: () => void;
    this.requestQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      const remaining = Math.max(this.backoffUntil, this.nextRequestAt) - this.now();
      if (remaining > 0) await this.sleep(remaining);
      this.nextRequestAt = this.now() + this.minimumIntervalMs;
    } finally {
      release();
    }
  }

  record429(delayMs: number): void {
    this.last429At = this.now();
    this.backoffUntil = Math.max(this.backoffUntil, this.last429At + Math.max(0, delayMs));
  }

  snapshot(): ProviderBackoffSnapshot {
    const now = this.now();
    return {
      backoffUntil: this.backoffUntil > now ? new Date(this.backoffUntil).toISOString() : null,
      last429At: this.last429At === null ? null : new Date(this.last429At).toISOString(),
    };
  }
}
