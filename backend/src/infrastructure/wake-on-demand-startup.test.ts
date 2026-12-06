import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { createContainer } from './container.js';
import { startWakeOnDemandQueues } from './start-wake-on-demand-queues.js';
import type { AppConfig } from './config.js';

describe('wake-on-demand queue startup', () => {
  it('registers both drains and triggers startup catch-up exactly once', async () => {
    const container = createContainer(testConfig());
    const register = vi.spyOn(container.queueScheduler, 'register');
    const trigger = vi.spyOn(container.queueScheduler, 'trigger').mockImplementation(() => {});

    startWakeOnDemandQueues(container);

    expect(register.mock.calls.map(([queue]) => queue)).toEqual(['inbound', 'push']);
    expect(trigger.mock.calls).toEqual([['inbound'], ['push']]);
    await container.close();
  });

  it('is invoked by the backend entrypoint before the HTTP app is created', () => {
    const source = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');

    expect(source).toContain("import { startWakeOnDemandQueues } from './infrastructure/start-wake-on-demand-queues.js';");
    expect(source.indexOf('startWakeOnDemandQueues(container);')).toBeGreaterThanOrEqual(0);
    expect(source.indexOf('startWakeOnDemandQueues(container);')).toBeLessThan(source.indexOf('const app = createApp(container);'));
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
