import { randomUUID } from 'node:crypto';
import type { InboundEventRecord, InboundEventStore } from '../application/ports.js';
import type { DatabasePool } from './database.js';

export class PostgresInboundEventStore implements InboundEventStore {
  constructor(private readonly pool: DatabasePool) {}

  async enqueue(input: { channel: InboundEventRecord['channel']; providerEventId: string; payload: unknown; now: Date }) {
    const result = await this.pool.query(
      `insert into inbound_webhook_events (id, channel, provider_event_id, payload, correlation_id, next_attempt_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (channel, provider_event_id) do nothing returning id`,
      [randomUUID(), input.channel, input.providerEventId, input.payload, randomUUID(), input.now]
    );
    return { accepted: result.rowCount === 1 };
  }

  async claim(input: { now: Date; limit?: number }) {
    const result = await this.pool.query(
      `with candidates as (
        select id from inbound_webhook_events
        where (status = 'pending' and next_attempt_at <= $1)
           or (status = 'processing' and (locked_at is null or locked_at <= $1::timestamptz - interval '5 minutes'))
        order by created_at for update skip locked limit $2
      ) update inbound_webhook_events event set status = 'processing', attempts = attempts + 1, locked_at = now(), updated_at = now()
      from candidates where event.id = candidates.id
      returning event.id, event.channel, event.provider_event_id, event.payload, event.attempts, event.status, event.next_attempt_at, event.locked_at`,
      [input.now, input.limit ?? 10]
    );
    return result.rows.map((row): InboundEventRecord => ({
      id: row.id, channel: row.channel, providerEventId: row.provider_event_id, payload: row.payload,
      attempts: row.attempts, status: row.status, nextAttemptAt: row.next_attempt_at,
      lockedAt: row.locked_at ?? undefined
    }));
  }

  async markProcessed(id: string) {
    await this.pool.query(`update inbound_webhook_events set status = 'processed', locked_at = null, updated_at = now() where id = $1`, [id]);
  }

  async markFailed(input: { id: string; attempts: number; now: Date; errorMessage: string }) {
    const deadLetter = input.attempts >= 3;
    await this.pool.query(`update inbound_webhook_events set status = $2, next_attempt_at = $3, last_error = $4, locked_at = null, updated_at = now() where id = $1`, [input.id, deadLetter ? 'dead_letter' : 'pending', new Date(input.now.getTime() + Math.min(60_000, 1_000 * 2 ** input.attempts)), input.errorMessage.slice(0, 240)]);
  }

  async peekNextRunAt() {
    const result = await this.pool.query(
      `select min(next_run_at) as next_run_at
       from (
         select next_attempt_at as next_run_at
         from inbound_webhook_events
         where status = 'pending'
         union all
         select coalesce(locked_at + interval '5 minutes', now())
         from inbound_webhook_events
         where status = 'processing'
       ) upcoming`
    );
    const value = result.rows[0]?.next_run_at;
    if (!value) return undefined;
    return value instanceof Date ? value : new Date(value);
  }
}
