import type { AppContainer } from './container.js';
import { registerWakeOnDemandQueues } from './wake-on-demand-queues.js';

export function startWakeOnDemandQueues(container: AppContainer) {
  registerWakeOnDemandQueues(container);
  container.queueScheduler.trigger('inbound');
  container.queueScheduler.trigger('push');
}
