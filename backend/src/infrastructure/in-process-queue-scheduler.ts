export interface QueueDrainResult {
  nextRunAt?: Date;
}

export type QueueDrain = () => Promise<QueueDrainResult>;

type SchedulerLogger = {
  warn(message: string, metadata?: Record<string, unknown>): void;
};

type QueueState = {
  drain: QueueDrain;
  timer?: NodeJS.Timeout;
  timerRunAt?: number;
  running: boolean;
  requestedRunAt?: number;
  active?: Promise<void>;
  failureCount: number;
};

export class InProcessQueueScheduler {
  private readonly queues = new Map<string, QueueState>();
  private closed = false;

  constructor(
    private readonly options: {
      logger?: SchedulerLogger;
      errorRetryDelayMs?: number;
    } = {}
  ) {}

  register(name: string, drain: QueueDrain) {
    if (this.queues.has(name)) throw new Error(`Queue '${name}' is already registered.`);
    this.queues.set(name, { drain, running: false, failureCount: 0 });
  }

  trigger(name: string, delayMs = 0) {
    if (this.closed) return;
    const queue = this.queues.get(name);
    if (!queue) {
      this.options.logger?.warn('queue_trigger_ignored', { queue: name, reason: 'unregistered' });
      return;
    }
    this.schedule(name, queue, Date.now() + Math.max(0, delayMs));
  }

  async close(graceTimeoutMs = 1_000) {
    this.closed = true;
    for (const queue of this.queues.values()) {
      if (queue.timer) clearTimeout(queue.timer);
      queue.timer = undefined;
      queue.timerRunAt = undefined;
    }

    const active = [...this.queues.values()].map((queue) => queue.active).filter((promise): promise is Promise<void> => promise !== undefined);
    if (!active.length) return;

    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(active),
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, graceTimeoutMs);
        timeout.unref?.();
      })
    ]);
    if (timeout) clearTimeout(timeout);
  }

  private schedule(name: string, queue: QueueState, runAt: number) {
    if (this.closed) return;
    if (queue.running) {
      queue.requestedRunAt = queue.requestedRunAt === undefined ? runAt : Math.min(queue.requestedRunAt, runAt);
      return;
    }
    if (queue.timer && queue.timerRunAt !== undefined && queue.timerRunAt <= runAt) return;
    if (queue.timer) clearTimeout(queue.timer);

    queue.timerRunAt = runAt;
    queue.timer = setTimeout(() => {
      queue.timer = undefined;
      queue.timerRunAt = undefined;
      this.start(name, queue);
    }, Math.max(0, runAt - Date.now()));
    queue.timer.unref?.();
  }

  private start(name: string, queue: QueueState) {
    if (this.closed || queue.running) return;
    queue.running = true;

    const active = (async () => {
      let nextRunAt: number | undefined;
      do {
        try {
          const result = await queue.drain();
          queue.failureCount = 0;
          nextRunAt = result.nextRunAt?.getTime();
        } catch {
          queue.failureCount += 1;
          const baseDelay = this.options.errorRetryDelayMs ?? 1_000;
          const retryDelay = Math.min(60_000, baseDelay * 2 ** Math.min(7, queue.failureCount - 1));
          nextRunAt = Date.now() + retryDelay;
          this.options.logger?.warn('queue_drain_failed', { queue: name, failures: queue.failureCount, retryDelayMs: retryDelay });
        }

        if (queue.requestedRunAt !== undefined) {
          nextRunAt = nextRunAt === undefined ? queue.requestedRunAt : Math.min(nextRunAt, queue.requestedRunAt);
          queue.requestedRunAt = undefined;
        }
      } while (!this.closed && nextRunAt !== undefined && nextRunAt <= Date.now());

      queue.running = false;
      if (!this.closed && nextRunAt !== undefined) this.schedule(name, queue, nextRunAt);
    })();

    queue.active = active;
    void active.finally(() => {
      if (queue.active === active) queue.active = undefined;
    });
  }
}
