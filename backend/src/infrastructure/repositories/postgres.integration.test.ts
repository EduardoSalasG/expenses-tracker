import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { createPool } from '../database.js';
import { PostgresInboundEventStore } from '../postgres-inbound-event.store.js';
import {
  PostgresCategoryRepository,
  PostgresExpenseRepository,
  PostgresIncomeRepository,
  PostgresMessagingMessageAuditRepository,
  PostgresPushDeliveryRepository,
  PostgresPushSubscriptionRepository,
  PostgresReportDispatchRepository,
  PostgresUserRepository
} from './postgres.js';

const runIntegration = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeIntegration = runIntegration ? describe : describe.skip;

describeIntegration('Postgres repositories integration', () => {
  it('enforces tenant isolation for expenses list/read paths', async () => {
    const { pool, close } = createIntegrationContext();
    try {
      const users = new PostgresUserRepository(pool);
      const categories = new PostgresCategoryRepository(pool);
      const expenses = new PostgresExpenseRepository(pool);

      const userA = await users.upsertByPhoneNumber({
        phoneNumber: randomPhone(),
        firstName: 'Tenant',
        lastName: 'A',
        preferredName: 'A',
        email: undefined,
        countryOfResidence: 'Chile',
        preferredCurrency: 'CLP'
      });
      const userB = await users.upsertByPhoneNumber({
        phoneNumber: randomPhone(),
        firstName: 'Tenant',
        lastName: 'B',
        preferredName: 'B',
        email: undefined,
        countryOfResidence: 'Chile',
        preferredCurrency: 'CLP'
      });

      await categories.ensureDefaults(userA.tenantId);
      await categories.ensureDefaults(userB.tenantId);
      const categoryA = (await categories.listByTenant(userA.tenantId)).find((item) => !item.parentId);
      const categoryB = (await categories.listByTenant(userB.tenantId)).find((item) => !item.parentId);
      if (!categoryA || !categoryB) throw new Error('Missing default categories in integration test.');

      await expenses.create({
        tenantId: userA.tenantId,
        userId: userA.id,
        date: '2026-05-01T12:00:00.000Z',
        amount: 10000,
        currency: 'CLP',
        concept: 'tenant-a-expense',
        categoryId: categoryA.id,
        paymentMethod: { kind: 'cash' }
      });
      await expenses.create({
        tenantId: userB.tenantId,
        userId: userB.id,
        date: '2026-05-01T12:00:00.000Z',
        amount: 20000,
        currency: 'CLP',
        concept: 'tenant-b-expense',
        categoryId: categoryB.id,
        paymentMethod: { kind: 'cash' }
      });

      const tenantARecent = await expenses.listRecent(userA.tenantId, 10);
      const tenantBRecent = await expenses.listRecent(userB.tenantId, 10);

      expect(tenantARecent.some((item) => item.concept === 'tenant-a-expense')).toBe(true);
      expect(tenantARecent.some((item) => item.concept === 'tenant-b-expense')).toBe(false);
      expect(tenantBRecent.some((item) => item.concept === 'tenant-b-expense')).toBe(true);
      expect(tenantBRecent.some((item) => item.concept === 'tenant-a-expense')).toBe(false);
    } finally {
      await close();
    }
  });

  it('filters expense installments and incomes by concept within one tenant', async () => {
    const { pool, close } = createIntegrationContext();
    try {
      const users = new PostgresUserRepository(pool);
      const categories = new PostgresCategoryRepository(pool);
      const expenses = new PostgresExpenseRepository(pool);
      const incomes = new PostgresIncomeRepository(pool);
      const user = await users.upsertByPhoneNumber({
        phoneNumber: randomPhone(), firstName: 'Filter', lastName: 'User', preferredName: 'Filter',
        email: undefined, countryOfResidence: 'Chile', preferredCurrency: 'CLP'
      });
      await categories.ensureDefaults(user.tenantId);
      const root = (await categories.listByTenant(user.tenantId)).find((category) => !category.parentId);
      if (!root) throw new Error('Missing default root category in integration test.');
      const subcategory = await categories.create({ tenantId: user.tenantId, name: 'Subscriptions', parentId: root.id, isDefault: false });
      const matching = await expenses.create({
        tenantId: user.tenantId, userId: user.id, date: '2026-09-12T00:00:00.000Z', amount: 15000,
        currency: 'CLP', concept: 'Netflix Familiar', categoryId: root.id, subcategoryId: subcategory.id,
        paymentMethod: { kind: 'card', bank: 'Banco de Prueba', cardType: 'credit' }
      });
      await expenses.create({
        tenantId: user.tenantId, userId: user.id, date: '2026-09-12T00:00:00.000Z', amount: 9000,
        currency: 'CLP', concept: 'Spotify Familiar', categoryId: root.id, subcategoryId: subcategory.id,
        paymentMethod: { kind: 'card', bank: 'Banco de Prueba', cardType: 'credit' }
      });
      const income = await incomes.create({
        tenantId: user.tenantId, userId: user.id, date: '2026-09-01T00:00:00.000Z', amount: 100000,
        currency: 'CLP', concept: 'Sueldo Septiembre'
      });

      await expect(expenses.list({ tenantId: user.tenantId, concept: 'netflix', subcategoryId: subcategory.id, limit: 10 }))
        .resolves.toEqual([expect.objectContaining({ id: matching.id })]);
      await expect(incomes.list({ tenantId: user.tenantId, concept: 'SUELDO', limit: 10 }))
        .resolves.toEqual([expect.objectContaining({ id: income.id })]);
    } finally {
      await close();
    }
  });

  it('enforces idempotent audit reservation by channel + provider id', async () => {
    const { pool, close } = createIntegrationContext();
    try {
      const audits = new PostgresMessagingMessageAuditRepository(pool);
      const providerMessageId = `wamid.int-${randomUUID()}`;
      const first = await audits.reserve({
        providerMessageId,
        channel: 'whatsapp',
        fromPhoneNumber: randomPhone(),
        message: 'CLP 15000 groceries cash'
      });
      const second = await audits.reserve({
        providerMessageId,
        channel: 'whatsapp',
        fromPhoneNumber: randomPhone(),
        message: 'CLP 15000 groceries cash'
      });

      expect(first).toBe(true);
      expect(second).toBe(false);
    } finally {
      await close();
    }
  });

  it('avoids duplicate scheduled dispatch reservations and allows retry after failed', async () => {
    const { pool, close } = createIntegrationContext();
    try {
      await ensureReportDispatchesTable(pool);
      const users = new PostgresUserRepository(pool);
      const dispatches = new PostgresReportDispatchRepository(pool);
      const user = await users.upsertByPhoneNumber({
        phoneNumber: randomPhone(),
        firstName: 'Dispatch',
        lastName: 'User',
        preferredName: 'Dispatch',
        email: undefined,
        countryOfResidence: 'Chile',
        preferredCurrency: 'CLP'
      });
      const periodFrom = '2026-05-01T00:00:00.000Z';
      const periodTo = '2026-05-31T23:59:59.000Z';

      const firstReserve = await dispatches.reserve({
        tenantId: user.tenantId,
        userId: user.id,
        frequency: 'monthly',
        periodFrom,
        periodTo,
        channel: 'whatsapp'
      });
      const secondReserve = await dispatches.reserve({
        tenantId: user.tenantId,
        userId: user.id,
        frequency: 'monthly',
        periodFrom,
        periodTo,
        channel: 'whatsapp'
      });
      await dispatches.markFailed({
        userId: user.id,
        frequency: 'monthly',
        periodFrom,
        periodTo,
        channel: 'whatsapp',
        errorMessage: 'simulated'
      });
      const thirdReserveAfterFailure = await dispatches.reserve({
        tenantId: user.tenantId,
        userId: user.id,
        frequency: 'monthly',
        periodFrom,
        periodTo,
        channel: 'whatsapp'
      });

      expect(firstReserve).toBe(true);
      expect(secondReserve).toBe(false);
      expect(thirdReserveAfterFailure).toBe(true);
    } finally {
      await close();
    }
  });

  it('atomically claims a Push delivery for only one concurrent worker', async () => {
    const { pool, close } = createIntegrationContext();
    try {
      const users = new PostgresUserRepository(pool);
      const categories = new PostgresCategoryRepository(pool);
      const expenses = new PostgresExpenseRepository(pool);
      const subscriptions = new PostgresPushSubscriptionRepository(pool);
      const deliveries = new PostgresPushDeliveryRepository(pool);
      const user = await users.upsertByPhoneNumber({ phoneNumber: randomPhone(), firstName: 'Push', lastName: 'Worker', preferredName: 'Push', email: undefined, countryOfResidence: 'Chile', preferredCurrency: 'CLP' });
      await categories.ensureDefaults(user.tenantId);
      const category = (await categories.listByTenant(user.tenantId)).find((item) => !item.parentId);
      if (!category) throw new Error('Missing default category for Push integration test.');
      const expense = await expenses.create({ tenantId: user.tenantId, userId: user.id, date: '2026-11-02T00:00:00.000Z', amount: 5000, currency: 'CLP', concept: 'Shared groceries', categoryId: category.id, paymentMethod: { kind: 'cash' } });
      await subscriptions.upsert({ userId: user.id, endpoint: `https://push.example/${randomUUID()}`, p256dh: 'key', auth: 'auth' });
      const subscription = (await subscriptions.listActiveByUserIds([user.id]))[0];
      await deliveries.enqueue({ expenseId: expense.id, subscriptionId: subscription.id, payload: { title: 'Gasto creado', body: 'Casa', url: '/expenses' } });

      const [first, second] = await Promise.all([deliveries.takePending(1), deliveries.takePending(1)]);

      expect(first.length + second.length).toBe(1);
      const claimed = first[0] ?? second[0];
      await deliveries.markFailed(claimed.id, 'simulated retry');
      await expect(deliveries.takePending(1)).resolves.toHaveLength(0);
      await expect(deliveries.peekNextRunAt()).resolves.toBeInstanceOf(Date);
      await pool.query(
        `update push_deliveries set next_attempt_at = now() - interval '1 second' where id = $1`,
        [claimed.id]
      );
      await expect(deliveries.takePending(1)).resolves.toHaveLength(1);
    } finally {
      await close();
    }
  });

  it('recovers an inbound event only after its processing lease expires', async () => {
    const { pool, close } = createIntegrationContext();
    try {
      const events = new PostgresInboundEventStore(pool);
      const now = new Date();
      await events.enqueue({
        channel: 'telegram',
        providerEventId: randomUUID(),
        payload: { channel: 'telegram', providerName: 'Telegram', bodyShape: 'test', messages: [], statuses: [] },
        now
      });

      const [claimed] = await events.claim({ now, limit: 1 });
      expect(claimed.status).toBe('processing');
      expect(claimed.lockedAt).toBeInstanceOf(Date);
      await expect(events.claim({ now: new Date(now.getTime() + 1_000), limit: 1 })).resolves.toHaveLength(0);

      await pool.query(
        `update inbound_webhook_events set locked_at = now() - interval '6 minutes' where id = $1`,
        [claimed.id]
      );
      const [recovered] = await events.claim({ now: new Date(now.getTime() + 2_000), limit: 1 });
      expect(recovered.id).toBe(claimed.id);
      expect(recovered.attempts).toBe(claimed.attempts + 1);

      await events.markProcessed(recovered.id);
      await expect(events.peekNextRunAt()).resolves.toBeUndefined();
    } finally {
      await close();
    }
  });
});

function createIntegrationContext() {
  const config = loadConfig();
  const pool = createPool(config);
  return {
    pool,
    close: () => pool.end()
  };
}

function randomPhone() {
  const suffix = Math.floor(Math.random() * 1_000_000_000)
    .toString()
    .padStart(9, '0');
  return `+569${suffix}`;
}

async function ensureReportDispatchesTable(pool: ReturnType<typeof createPool>) {
  await pool.query(`
    create table if not exists report_dispatches (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null references tenants(id) on delete cascade,
      user_id uuid not null references users(id) on delete cascade,
      channel text not null default 'whatsapp',
      frequency text not null check (frequency in ('daily', 'weekly', 'monthly', 'yearly')),
      period_from timestamptz not null,
      period_to timestamptz not null,
      status text not null check (status in ('pending', 'sent', 'failed')),
      sent_at timestamptz,
      error_message text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `);
  await pool.query(`
    create unique index if not exists report_dispatches_unique_active_idx
      on report_dispatches (channel, frequency, period_from, period_to, user_id)
      where status in ('pending', 'sent')
  `);
}
