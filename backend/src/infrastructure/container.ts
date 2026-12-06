import type { AppConfig } from './config.js';
import { createPool, pingDatabase } from './database.js';
import { ResendEmailProvider } from './email-providers/resend.provider.js';
import { createLogger } from './logger.js';
import { createMessageInterpreter } from './message-interpreter.provider.js';
import { createCategoryTranslator } from './category-translator.provider.js';
import { ScryptPasswordHasher } from './password-hasher.service.js';
import { JwtTokenService } from './token.service.js';
import { ChannelMessagingRouter } from './messaging-providers/channel-messaging-router.js';
import { TelegramProvider } from './messaging-providers/telegram.provider.js';
import { WhatsAppCloudProvider } from './messaging-providers/whatsapp.provider.js';
import {
  InMemoryBudgetRepository,
  InMemoryBankOptionRepository,
  InMemoryCategoryRepository,
  InMemoryCategoryPreferenceRepository,
  InMemoryEmailMagicLinkTokenRepository,
  InMemoryExpenseRepository,
  InMemoryFinancialAccountRepository,
  InMemoryIncomeRepository,
  InMemoryMessagingMessageAuditRepository,
  InMemoryMessagingPendingDraftRepository,
  InMemoryOtpRepository,
  InMemoryPaymentMethodOptionRepository,
  InMemoryRegistrationLeadRepository,
  InMemoryReportDispatchRepository,
  InMemoryPushSubscriptionRepository,
  InMemoryPushDeliveryRepository,
  InMemoryTelegramLinkTokenRepository,
  InMemoryUserRepository
} from './repositories/in-memory.js';
import {
  PostgresBudgetRepository,
  PostgresBankOptionRepository,
  PostgresCategoryRepository,
  PostgresCategoryPreferenceRepository,
  PostgresEmailMagicLinkTokenRepository,
  PostgresExpenseRepository,
  PostgresFinancialAccountRepository,
  PostgresIncomeRepository,
  PostgresMessagingMessageAuditRepository,
  PostgresMessagingPendingDraftRepository,
  PostgresOtpRepository,
  PostgresPaymentMethodOptionRepository,
  PostgresRegistrationLeadRepository,
  PostgresReportDispatchRepository,
  PostgresPushSubscriptionRepository,
  PostgresPushDeliveryRepository,
  PostgresTelegramLinkTokenRepository,
  PostgresUserRepository
} from './repositories/postgres.js';
import {
  ConsumeTelegramLinkTokenUseCase,
  ConsumeEmailMagicLinkUseCase,
  CreateTelegramRegistrationLinkUseCase,
  FinanceUseCases,
  FinancialAccountsUseCases,
  LoginWebUseCase,
  ProcessInboundFinanceMessageUseCase,
  RefreshSessionUseCase,
  RegisterWebUseCase,
  RequestEmailMagicLinkUseCase,
  RequestTelegramLinkTokenUseCase,
  RequestOtpUseCase,
  SaveRegistrationLeadUseCase,
  SendDueReportsUseCase,
  SendMonthlyAccountEmailReportsUseCase,
  RegisterPushSubscriptionUseCase,
  QueueSharedExpensePushUseCase,
  UpdateProfileUseCase,
  UpdateReportPreferencesUseCase,
  VerifyOtpUseCase
} from '../application/use-cases.js';
import { CategoryTranslationService } from '../application/services/category-translation.service.js';
import { CategoryPreferenceService } from '../application/services/category-preference.service.js';
import { InMemoryRateLimitStore } from './rate-limit.store.js';
import { InMemoryInboundEventStore } from './inbound-event.store.js';
import { PostgresInboundEventStore } from './postgres-inbound-event.store.js';
import { InProcessQueueScheduler } from './in-process-queue-scheduler.js';

export function createContainer(config: AppConfig) {
  const logger = createLogger(config);
  const queueScheduler = new InProcessQueueScheduler({ logger });
  const clock = { now: () => new Date() };
  const rateLimits = new InMemoryRateLimitStore();
  const pool = config.useInMemoryRepositories ? undefined : createPool(config);
  const inboundEvents = pool ? new PostgresInboundEventStore(pool) : new InMemoryInboundEventStore();
  const users = pool ? new PostgresUserRepository(pool) : new InMemoryUserRepository();
  const otps = pool ? new PostgresOtpRepository(pool) : new InMemoryOtpRepository();
  const categories = pool ? new PostgresCategoryRepository(pool) : new InMemoryCategoryRepository();
  const banks = pool ? new PostgresBankOptionRepository(pool) : new InMemoryBankOptionRepository();
  const paymentMethodOptions = pool ? new PostgresPaymentMethodOptionRepository(pool) : new InMemoryPaymentMethodOptionRepository();
  const registrationLeads = pool ? new PostgresRegistrationLeadRepository(pool) : new InMemoryRegistrationLeadRepository();
  const expenses = pool ? new PostgresExpenseRepository(pool) : new InMemoryExpenseRepository();
  const financialAccounts = pool
    ? new PostgresFinancialAccountRepository(pool)
    : new InMemoryFinancialAccountRepository(users, expenses as InMemoryExpenseRepository);
  const categoryPreferenceRepository = pool
    ? new PostgresCategoryPreferenceRepository(pool)
    : new InMemoryCategoryPreferenceRepository(financialAccounts, categories);
  const categoryPreferences = new CategoryPreferenceService(categoryPreferenceRepository);
  const incomes = pool ? new PostgresIncomeRepository(pool) : new InMemoryIncomeRepository();
  const budgets = pool ? new PostgresBudgetRepository(pool) : new InMemoryBudgetRepository();
  const messageAudits = pool ? new PostgresMessagingMessageAuditRepository(pool) : new InMemoryMessagingMessageAuditRepository();
  const pendingDrafts = pool ? new PostgresMessagingPendingDraftRepository(pool) : new InMemoryMessagingPendingDraftRepository();
  const reportDispatches = pool ? new PostgresReportDispatchRepository(pool) : new InMemoryReportDispatchRepository();
  const pushSubscriptions = pool ? new PostgresPushSubscriptionRepository(pool) : new InMemoryPushSubscriptionRepository();
  const pushDeliveries = pool ? new PostgresPushDeliveryRepository(pool) : new InMemoryPushDeliveryRepository(pushSubscriptions as InMemoryPushSubscriptionRepository);
  const telegramLinkTokens = pool ? new PostgresTelegramLinkTokenRepository(pool) : new InMemoryTelegramLinkTokenRepository();
  const emailMagicLinks = pool ? new PostgresEmailMagicLinkTokenRepository(pool) : new InMemoryEmailMagicLinkTokenRepository();
  const tokens = new JwtTokenService(config);
  const passwords = new ScryptPasswordHasher();
  const email = new ResendEmailProvider(config, logger);
  const whatsappMessaging = new WhatsAppCloudProvider(config, logger);
  const telegramMessaging = new TelegramProvider(config, logger);
  const messaging = new ChannelMessagingRouter({
    whatsapp: whatsappMessaging,
    telegram: telegramMessaging
  });
  const interpreter = createMessageInterpreter(config, logger);
  const categoryTranslations = new CategoryTranslationService(categories, createCategoryTranslator(config, logger));
  const finance = new FinanceUseCases(
    expenses,
    incomes,
    budgets,
    categories,
    banks,
    paymentMethodOptions,
    financialAccounts,
    categoryTranslations,
    new QueueSharedExpensePushUseCase(financialAccounts, pushSubscriptions, pushDeliveries, () => queueScheduler.trigger('push'))
  );
  const financialAccountsUseCases = new FinancialAccountsUseCases(
    financialAccounts,
    categories,
    budgets,
    banks,
    paymentMethodOptions,
    users,
    {
      email,
      frontendPublicOrigin: config.frontendPublicOrigin,
      now: clock.now
    }
  );
  const processInboundFinanceMessage = new ProcessInboundFinanceMessageUseCase(
    users,
    financialAccounts,
    categories,
    expenses,
    incomes,
    budgets,
    banks,
    paymentMethodOptions,
    messageAudits,
    pendingDrafts,
    messaging,
    interpreter,
    clock,
    { frontendPublicOrigin: config.frontendPublicOrigin },
    categoryTranslations,
    categoryPreferences
  );

  return {
    config,
    logger,
    users,
    financialAccounts,
    tokens,
    messaging,
    rateLimits,
    inboundEvents,
    queueScheduler,
    pushDeliveries,
    pushSubscriptions,
    categoryTranslations,
    categoryPreferences,
    close: async () => {
      await queueScheduler.close();
      await pool?.end();
    },
    readinessCheck: async () => {
      if (!pool) {
        return { status: 'ok' as const, checks: { database: 'in-memory' } };
      }
      await pingDatabase(pool);
      return { status: 'ok' as const, checks: { database: 'ok' } };
    },
    useCases: {
      saveRegistrationLead: new SaveRegistrationLeadUseCase(registrationLeads),
      registerWeb: new RegisterWebUseCase(users, categories, financialAccounts, passwords, tokens, registrationLeads, email, {
        frontendPublicOrigin: config.frontendPublicOrigin,
        logger
      }),
      loginWeb: new LoginWebUseCase(users, passwords, financialAccounts, tokens),
      requestEmailMagicLink: new RequestEmailMagicLinkUseCase(users, emailMagicLinks, email, clock, {
        frontendPublicOrigin: config.frontendPublicOrigin
      }),
      consumeEmailMagicLink: new ConsumeEmailMagicLinkUseCase(emailMagicLinks, users, financialAccounts, tokens, clock),
      requestOtp: new RequestOtpUseCase(users, otps, messaging, clock, {
        exposeOtpInResponse: config.nodeEnv !== 'production' && config.otpDebugResponseEnabled
      }),
      requestTelegramLinkToken: new RequestTelegramLinkTokenUseCase(telegramLinkTokens, clock),
      createTelegramRegistrationLink: new CreateTelegramRegistrationLinkUseCase(tokens, {
        telegramBotUsername: config.telegramBotUsername
      }),
      consumeTelegramLinkToken: new ConsumeTelegramLinkTokenUseCase(telegramLinkTokens, users, tokens, clock),
      verifyOtp: new VerifyOtpUseCase(users, otps, categories, financialAccounts, tokens, clock, messaging, {
        frontendPublicOrigin: config.frontendPublicOrigin
      }),
      refreshSession: new RefreshSessionUseCase(users, financialAccounts, tokens),
      processInboundFinanceMessage,
      finance,
      financialAccounts: financialAccountsUseCases,
      updateProfile: new UpdateProfileUseCase(users),
      updateReportPreferences: new UpdateReportPreferencesUseCase(users),
      registerPushSubscription: new RegisterPushSubscriptionUseCase(pushSubscriptions),
      sendDueReports: new SendDueReportsUseCase(users, finance, messaging, reportDispatches, clock)
      ,sendMonthlyAccountEmailReports: new SendMonthlyAccountEmailReportsUseCase(financialAccounts, finance, reportDispatches, email)
    }
  };
}

export type AppContainer = ReturnType<typeof createContainer>;
