import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InProcessQueueScheduler } from './in-process-queue-scheduler.js';

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('InProcessQueueScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('serializes one queue and coalesces concurrent triggers while it is running', async () => {
    const scheduler = new InProcessQueueScheduler();
    let releaseFirst!: () => void;
    let concurrent = 0;
    let maxConcurrent = 0;
    const drain = vi.fn()
      .mockImplementationOnce(async () => {
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        await new Promise<void>((resolve) => { releaseFirst = resolve; });
        concurrent -= 1;
        return {};
      })
      .mockResolvedValue({});
    scheduler.register('inbound', drain);

    scheduler.trigger('inbound');
    await vi.advanceTimersByTimeAsync(0);
    expect(drain).toHaveBeenCalledTimes(1);

    scheduler.trigger('inbound');
    scheduler.trigger('inbound');
    releaseFirst();
    await flushMicrotasks();

    expect(drain).toHaveBeenCalledTimes(2);
    expect(maxConcurrent).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(drain).toHaveBeenCalledTimes(2);
    await scheduler.close();
  });

  it('defers the next execution to the concrete nextRunAt returned by the drain', async () => {
    const scheduler = new InProcessQueueScheduler();
    const drain = vi.fn().mockImplementation(async () => ({ nextRunAt: new Date(Date.now() + 1_000) }));
    scheduler.register('push', drain);

    scheduler.trigger('push');
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(drain).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(drain).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(drain).toHaveBeenCalledTimes(2);
    await scheduler.close();
  });

  it('does not poll when the drain returns no future work', async () => {
    const scheduler = new InProcessQueueScheduler();
    const drain = vi.fn().mockResolvedValue({});
    scheduler.register('inbound', drain);

    scheduler.trigger('inbound');
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(drain).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(drain).toHaveBeenCalledTimes(1);
    await scheduler.close();
  });

  it('retries a failed drain with a delayed wake instead of throwing into the process', async () => {
    const logger = { warn: vi.fn() };
    const scheduler = new InProcessQueueScheduler({ logger, errorRetryDelayMs: 500 });
    const drain = vi.fn()
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValue({});
    scheduler.register('push', drain);

    scheduler.trigger('push');
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(drain).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('queue_drain_failed', expect.objectContaining({ queue: 'push' }));

    await vi.advanceTimersByTimeAsync(499);
    expect(drain).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(drain).toHaveBeenCalledTimes(2);
    await scheduler.close();
  });

  it('cancels future timers when closed', async () => {
    const scheduler = new InProcessQueueScheduler();
    const drain = vi.fn().mockResolvedValue({ nextRunAt: new Date(Date.now() + 5_000) });
    scheduler.register('inbound', drain);

    scheduler.trigger('inbound');
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(drain).toHaveBeenCalledTimes(1);

    await scheduler.close();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(drain).toHaveBeenCalledTimes(1);
  });
});
