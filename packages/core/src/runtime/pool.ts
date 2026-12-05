export class QueueTimeoutError extends Error { constructor(readonly pool: string) { super(`concurrency limit reached for '${pool}'`); } }

/** Counting semaphore with a bounded wait queue. */
export class Pool {
  active = 0;
  private waiters: { resolve: (release: () => void) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }[] = [];
  constructor(readonly name: string, public max: number, public queueTimeoutMs: number) {}
  get queued() { return this.waiters.length; }

  tryAcquire(): (() => void) | undefined {
    if (this.active >= this.max) return undefined;
    this.active++;
    return this.releaser();
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    const release = this.tryAcquire();
    if (release) return Promise.resolve(release);
    if (this.queueTimeoutMs <= 0) return Promise.reject(new QueueTimeoutError(this.name));
    return new Promise((resolve, reject) => {
      const w: (typeof this.waiters)[number] = { resolve, reject };
      w.timer = setTimeout(() => { this.remove(w); reject(new QueueTimeoutError(this.name)); }, this.queueTimeoutMs);
      signal?.addEventListener("abort", () => { this.remove(w); clearTimeout(w.timer); reject(new Error("aborted")); }, { once: true });
      this.waiters.push(w);
    });
  }
  private remove(w: (typeof this.waiters)[number]) { const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); }
  private releaser() {
    let done = false;
    return () => {
      if (done) return; done = true;
      const next = this.waiters.shift();
      if (next) { clearTimeout(next.timer); next.resolve(this.releaser()); } else this.active--;
    };
  }
}
