import { randomUUID } from 'node:crypto';
import type { InboundEventRecord, InboundEventStore } from '../application/ports.js';
import type { MessagingChannel } from '../domain/index.js';

export const INBOUND_EVENT_LEASE_MS = 300_000;

export class InMemoryInboundEventStore implements InboundEventStore {
  private readonly events = new Map<string, InboundEventRecord>();

  async enqueue(input: { channel: MessagingChannel; providerEventId: string; payload: unknown; now: Date }) {
    const key = `${input.channel}:${input.providerEventId}`;
    if (this.events.has(key)) return { accepted: false };
    this.events.set(key, {
      id: randomUUID(), channel: input.channel, providerEventId: input.providerEventId,
      payload: input.payload, attempts: 0, status: 'pending', nextAttemptAt: input.now
    });
    return { accepted: true };
  }

  async claim(input: { now: Date; limit?: number }) {
    const leaseCutoff = new Date(input.now.getTime() - INBOUND_EVENT_LEASE_MS);
    return [...this.events.values()]
      .filter((event) =>
        (event.status === 'pending' && event.nextAttemptAt <= input.now) ||
        (event.status === 'processing' && (!event.lockedAt || event.lockedAt <= leaseCutoff))
      )
      .slice(0, input.limit ?? 10)
      .map((event): InboundEventRecord => {
        event.status = 'processing';
        event.attempts += 1;
        event.lockedAt = input.now;
        return { ...event };
      });
  }

  async markProcessed(id: string) {
    for (const event of this.events.values()) if (event.id === id) {
      event.status = 'processed';
      event.lockedAt = undefined;
    }
  }

  async markFailed(input: { id: string; attempts: number; now: Date; errorMessage: string }) {
    for (const event of this.events.values()) if (event.id === input.id) {
      event.status = input.attempts >= 3 ? 'dead_letter' : 'pending';
      event.nextAttemptAt = new Date(input.now.getTime() + Math.min(60_000, 1_000 * 2 ** input.attempts));
      event.lockedAt = undefined;
    }
  }

  async peekNextRunAt() {
    const times = [...this.events.values()].flatMap((event) => {
      if (event.status === 'pending') return [event.nextAttemptAt];
      if (event.status === 'processing') return [event.lockedAt ? new Date(event.lockedAt.getTime() + INBOUND_EVENT_LEASE_MS) : new Date(0)];
      return [];
    });
    if (!times.length) return undefined;
    return new Date(Math.min(...times.map((time) => time.getTime())));
  }
}
