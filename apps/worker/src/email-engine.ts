import type { Sql } from '@flare/db';
import type { createLogger } from '@flare/shared';
import type { Redis } from 'ioredis';
import { startAutomationWorker } from './automations.js';
import { startBroadcastWorker } from './broadcasts.js';
import { startInboundWorker } from './inbound.js';
import { periodicTask } from './lifecycle.js';
import { startMailWorker } from './mail.js';
import { startWebhookWorker } from './webhooks.js';

interface Dispatcher {
  worker: { on(event: 'error', listener: (err: Error) => void): unknown };
  dispatch(): PromiseLike<unknown>;
  close(): Promise<unknown>;
}

export function startEmailEngine(
  client: Sql,
  redis: Redis,
  encryptionKey: string,
  jwtSecret: string,
  logger: Pick<ReturnType<typeof createLogger>, 'error'>,
) {
  const mail = startMailWorker(client, redis, encryptionKey, jwtSecret);
  const dispatchers: [string, number, Dispatcher][] = [
    ['Inbound', 1000, startInboundWorker(client, redis, encryptionKey, jwtSecret)],
    ['Broadcast', 1000, startBroadcastWorker(client, redis, encryptionKey, jwtSecret)],
    ['Automation', 1000, startAutomationWorker(client, redis, encryptionKey, jwtSecret)],
    ['Webhook', 2000, startWebhookWorker(client, redis, encryptionKey)],
    ['Email', 2000, mail],
  ];
  const tasks = dispatchers.map(([name, milliseconds, dispatcher]) => {
    dispatcher.worker.on('error', (err) => logger.error({ err }, `${name} worker error`));
    return periodicTask(
      milliseconds,
      () => dispatcher.dispatch(),
      (err) => logger.error({ err }, `${name} dispatch failed`),
    );
  });
  tasks.push(
    periodicTask(
      10000,
      () => mail.verifyDomains(),
      (err) => logger.error({ err }, 'Domain verification failed'),
    ),
  );
  return {
    stop: () => Promise.all(tasks.map((task) => task.stop())),
    close: () => Promise.all(dispatchers.map(([, , dispatcher]) => dispatcher.close())),
  };
}
