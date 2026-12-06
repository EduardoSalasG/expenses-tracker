import webpush from 'web-push';
import type { AppContainer } from './container.js';
import { InboundMessagingService } from '../interfaces/http/services/inbound-messaging.service.js';
import { processPushDeliveryBatch } from './push-delivery-worker.js';

const DEFAULT_INBOUND_DRAIN_BATCH_SIZE = 25;
const DEFAULT_PUSH_DRAIN_BATCH_SIZE = 100;

export function registerWakeOnDemandQueues(container: AppContainer) {
  const inboundMessaging = new InboundMessagingService(container);
  container.queueScheduler.register('inbound', () => inboundMessaging.processPending(
    positiveInteger(process.env.INBOUND_EVENT_BATCH_SIZE, DEFAULT_INBOUND_DRAIN_BATCH_SIZE)
  ));
  container.queueScheduler.register('push', () => drainPushDeliveries(container));
  container.logger.info('wake_on_demand_queues_registered', { queues: ['inbound', 'push'] });
}

async function drainPushDeliveries(container: AppContainer) {
  if (!container.config.vapidPublicKey || !container.config.vapidPrivateKey) {
    container.logger.warn('push_delivery_drain_skipped', { reason: 'vapid_not_configured' });
    return {};
  }

  webpush.setVapidDetails(container.config.vapidSubject, container.config.vapidPublicKey, container.config.vapidPrivateKey);
  return processPushDeliveryBatch({
    deliveries: container.pushDeliveries,
    subscriptions: container.pushSubscriptions,
    logger: container.logger,
    send: (delivery) => webpush.sendNotification(
      { endpoint: delivery.endpoint, keys: { p256dh: delivery.p256dh, auth: delivery.auth } },
      JSON.stringify(delivery.payload)
    )
  }, positiveInteger(process.env.PUSH_DELIVERY_BATCH_SIZE, DEFAULT_PUSH_DRAIN_BATCH_SIZE));
}

function positiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}
