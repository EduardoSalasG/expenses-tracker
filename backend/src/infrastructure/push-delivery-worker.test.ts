import { describe, expect, it, vi } from 'vitest';
import { processPushDeliveryBatch } from './push-delivery-worker.js';

function delivery(id = 'one') {
  return { id, subscriptionId: 'sub-one', endpoint: 'https://push.test', p256dh: 'key', auth: 'auth', payload: { title: 'Gasto creado', body: 'Casa', url: '/expenses' } };
}

function dependencies(input: {
  deliveries?: Array<ReturnType<typeof delivery>>;
  send: () => Promise<unknown>;
  nextRunAt?: Date;
}) {
  const nextRunAt = input.nextRunAt ?? new Date('2026-12-06T00:00:02Z');
  return {
    deliveries: {
      takePending: vi.fn().mockResolvedValue(input.deliveries ?? [delivery()]),
      markSent: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue(undefined),
      peekNextRunAt: vi.fn().mockResolvedValue(nextRunAt)
    },
    subscriptions: { deactivate: vi.fn().mockResolvedValue(undefined) },
    logger: { info: vi.fn(), warn: vi.fn() },
    send: vi.fn(input.send),
    nextRunAt
  };
}

describe('processPushDeliveryBatch', () => {
  it('sends a delivery and returns processed count with the next durable wake time', async () => {
    const deps = dependencies({ send: async () => ({ statusCode: 201 }) });

    const result = await processPushDeliveryBatch(deps, 10);

    expect(result).toEqual({ processed: 1, nextRunAt: deps.nextRunAt });
    expect(deps.deliveries.markSent).toHaveBeenCalledWith('one');
    expect(deps.deliveries.markFailed).not.toHaveBeenCalled();
  });

  it('deactivates permanently invalid subscriptions without an immediate retry', async () => {
    const deps = dependencies({ send: async () => { throw { statusCode: 410 }; } });

    const result = await processPushDeliveryBatch(deps, 10);

    expect(result).toEqual({ processed: 1, nextRunAt: deps.nextRunAt });
    expect(deps.subscriptions.deactivate).toHaveBeenCalledWith('sub-one');
    expect(deps.deliveries.markFailed).toHaveBeenCalledWith('one', 'Push provider returned 410.');
    expect(deps.deliveries.markSent).not.toHaveBeenCalled();
  });

  it('marks transient provider failures and preserves the durable retry schedule', async () => {
    const deps = dependencies({ send: async () => { throw { statusCode: 500 }; } });

    const result = await processPushDeliveryBatch(deps, 10);

    expect(result).toEqual({ processed: 1, nextRunAt: deps.nextRunAt });
    expect(deps.subscriptions.deactivate).not.toHaveBeenCalled();
    expect(deps.deliveries.markFailed).toHaveBeenCalledWith('one', 'Push provider returned 500.');
  });
});
