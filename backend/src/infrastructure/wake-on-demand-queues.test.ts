import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { createContainer } from './container.js';
import { registerWakeOnDemandQueues } from './wake-on-demand-queues.js';
import type { AppConfig } from './config.js';

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe('wake-on-demand queue registration', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers inbound and push drains without polling when the queues are idle', async () => {
    const vapidKeys = webpush.generateVAPIDKeys();
    const container = createContainer(testConfig({ vapidPublicKey: vapidKeys.publicKey, vapidPrivateKey: vapidKeys.privateKey }));
    registerWakeOnDemandQueues(container);
    const claim = vi.spyOn(container.inboundEvents, 'claim');
    const takePending = vi.spyOn(container.pushDeliveries, 'takePending');

    container.queueScheduler.trigger('inbound');
    container.queueScheduler.trigger('push');
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();

    expect(claim).toHaveBeenCalledTimes(1);
    expect(takePending).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(claim).toHaveBeenCalledTimes(1);
    expect(takePending).toHaveBeenCalledTimes(1);
    await container.close();
  });
});

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: 'test',
    logLevel: 'debug',
    port: 0,
    databaseUrl: 'postgres://postgres:postgres@localhost:5432/expenses_tracker',
    jwtSecret: 'test-secret',
    jwtExpiresIn: '15m',
    refreshTokenExpiresInDays: 30,
    whatsappVerifyToken: 'verify-token',
    whatsappAppSecret: '',
    whatsappAccessToken: '',
    whatsappPhoneNumberId: '',
    whatsappBusinessAccountId: '',
    whatsappTestRecipientPhone: '',
    telegramBotToken: '',
    telegramBotApiBaseUrl: 'https://api.telegram.org',
    telegramWebhookSecretToken: 'telegram-test-secret',
    messageInterpreterProvider: 'deterministic',
    messageInterpreterApiKey: '',
    messageInterpreterBaseUrl: 'https://api.deepseek.com',
    messageInterpreterModel: 'deepseek-chat',
    messageInterpreterTemperature: 0.1,
    messageInterpreterHttpReferer: '',
    messageInterpreterAppName: 'Expenses Tracker',
    otpDebugResponseEnabled: false,
    frontendOrigin: 'http://localhost:4200',
    frontendOrigins: ['http://localhost:4200'],
    frontendPublicOrigin: 'http://localhost:4200',
    resendApiKey: '',
    resendApiBaseUrl: 'https://api.resend.com',
    resendFromEmail: '',
    vapidSubject: 'mailto:test@example.com',
    vapidPublicKey: '',
    vapidPrivateKey: '',
    telegramBotUsername: '',
    useInMemoryRepositories: true,
    legacyBudgetsEndpointsEnabled: true,
    ...overrides
  };
}
