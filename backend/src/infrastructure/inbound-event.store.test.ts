import { describe, expect, it } from 'vitest';
import { InMemoryInboundEventStore } from './inbound-event.store.js';

describe('InMemoryInboundEventStore', () => {
  it('deduplicates a provider event and claims it once', async () => {
    const store = new InMemoryInboundEventStore();
    const input = { channel: 'telegram' as const, providerEventId: 'update-1', payload: { message: 'hola' }, now: new Date('2026-09-18T00:00:00Z') };
    expect((await store.enqueue(input)).accepted).toBe(true);
    expect((await store.enqueue(input)).accepted).toBe(false);
    expect((await store.claim({ now: input.now })).map((event) => event.providerEventId)).toEqual(['update-1']);
    expect(await store.claim({ now: input.now })).toEqual([]);
  });

  it('retries with backoff and sends exhausted events to dead letter', async () => {
    const store = new InMemoryInboundEventStore();
    const now = new Date('2026-09-18T00:00:00Z');
    await store.enqueue({ channel: 'telegram', providerEventId: 'retry-1', payload: {}, now });
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const [event] = await store.claim({ now: new Date(now.getTime() + 120_000) });
      await store.markFailed({ id: event.id, attempts: attempt, now, errorMessage: 'provider unavailable' });
    }
    expect(await store.claim({ now: new Date(now.getTime() + 120_000) })).toEqual([]);
  });

  it('recovers processing events only after their lease expires and clears the lease when processed', async () => {
    const store = new InMemoryInboundEventStore();
    const now = new Date('2026-09-18T00:00:00Z');
    await store.enqueue({ channel: 'telegram', providerEventId: 'lease-1', payload: {}, now });

    const [first] = await store.claim({ now });
    expect(first.lockedAt).toEqual(now);
    expect(await store.claim({ now: new Date(now.getTime() + 299_999) })).toEqual([]);

    const [recovered] = await store.claim({ now: new Date(now.getTime() + 300_000) });
    expect(recovered.id).toBe(first.id);
    expect(recovered.attempts).toBe(2);

    await store.markProcessed(recovered.id);
    expect(await store.peekNextRunAt()).toBeUndefined();
  });

  it('exposes the next concrete wake time for retries and processing leases', async () => {
    const store = new InMemoryInboundEventStore();
    const now = new Date('2026-09-18T00:00:00Z');
    await store.enqueue({ channel: 'telegram', providerEventId: 'wake-lease', payload: {}, now });

    const [event] = await store.claim({ now });
    expect(await store.peekNextRunAt()).toEqual(new Date(now.getTime() + 300_000));

    await store.markFailed({ id: event.id, attempts: event.attempts, now, errorMessage: 'temporary' });
    expect(await store.peekNextRunAt()).toEqual(new Date(now.getTime() + 2_000));
  });
});
