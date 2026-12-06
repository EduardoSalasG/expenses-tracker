import webpush from 'web-push';
import { loadConfig } from './config.js';
import { createContainer } from './container.js';
import { processPushDeliveryBatch } from './push-delivery-worker.js';

const config = loadConfig();
if (!config.vapidPublicKey || !config.vapidPrivateKey) throw new Error('VAPID keys are required to process Push deliveries.');
webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
const container = createContainer(config);

try {
  const result = await processPushDeliveryBatch({
    deliveries: container.pushDeliveries,
    subscriptions: container.pushSubscriptions,
    logger: container.logger,
    send: (delivery) => webpush.sendNotification(
      { endpoint: delivery.endpoint, keys: { p256dh: delivery.p256dh, auth: delivery.auth } },
      JSON.stringify(delivery.payload)
    )
  }, Number(process.env.PUSH_DELIVERY_BATCH_SIZE ?? 100));
  container.logger.info('Push delivery worker finished.', { processed: result.processed, nextRunAt: result.nextRunAt?.toISOString() });
} finally {
  await container.close();
}
