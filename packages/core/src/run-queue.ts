/** What a queue is doing. A job whose run has started is no longer listed: the inbox says how that run is going. */
export interface QueueState {
  /** Not started yet, in the order they will be. */
  waiting: string[];
  /** Being prepared, with no run to show for it yet. */
  starting: string[];
  /** Could not be started, and why. Kept until the next batch. */
  failed: { key: string; error: string }[];
}

export interface QueueDeps<J extends { key: string }> {
  /** Starts one job. `done` resolves when its run has ended, however it ended. */
  start(job: J): Promise<{ ok: true; done: Promise<unknown> } | { ok: false; error: string }>;
  onChange?(): void;
  /** Nothing is waiting or running any more. */
  onIdle?(): void;
  /** How many may run at once. */
  limit?: number;
}

/**
 * Works through a batch the person chose, a few at a time (A5). One that cannot start is named and does not hold up the
 * rest. It lives in memory only: closing the app drops what had not started, so nothing starts by itself later.
 */
export class RunQueue<J extends { key: string }> {
  private waiting: J[] = [];
  private readonly active = new Map<string, 'starting' | 'running'>();
  private failed: QueueState['failed'] = [];
  constructor(private readonly d: QueueDeps<J>) {}

  /** Adds a batch. One already waiting or running here is not added twice. */
  add(jobs: readonly J[]): void {
    this.failed = [];
    for (const j of jobs) if (!this.has(j.key)) this.waiting.push(j);
    this.next();
    this.d.onChange?.();
  }

  has(key: string): boolean { return this.active.has(key) || this.waiting.some((j) => j.key === key); }

  /** Drops what has not started. What is already running carries on. */
  clear(): void {
    if (!this.waiting.length) return;
    this.waiting = [];
    this.d.onChange?.();
  }

  state(): QueueState {
    return { waiting: this.waiting.map((j) => j.key), starting: [...this.active].flatMap(([key, s]) => (s === 'starting' ? [key] : [])), failed: [...this.failed] };
  }

  private next(): void {
    while (this.waiting.length && this.active.size < (this.d.limit ?? 2)) void this.run(this.waiting.shift()!);
  }

  private async run(job: J): Promise<void> {
    this.active.set(job.key, 'starting');
    try {
      const r = await this.d.start(job);
      if (r.ok) {
        this.active.set(job.key, 'running');
        this.d.onChange?.();
        await r.done;
      } else this.failed.push({ key: job.key, error: r.error });
    } catch (e) { this.failed.push({ key: job.key, error: e instanceof Error ? e.message : String(e) }); }
    this.active.delete(job.key);
    this.next();
    this.d.onChange?.();
    if (!this.active.size) this.d.onIdle?.();
  }
}
