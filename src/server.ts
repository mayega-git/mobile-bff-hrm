import { Redis } from 'ioredis';

import { buildMobileBffApp } from './app.js';
import { RedisSessionStore } from './auth/session-store.js';
import { parseBffEnv } from './config/env.js';

const env = parseBffEnv(process.env);
const redis = new Redis({
  host: env.REDIS_HOST,
  port: env.REDIS_PORT,
  password: env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: 3,
});

const store = new RedisSessionStore(redis);
const app = buildMobileBffApp({ env, store });

const shutdown = async () => {
  await app.close();
  redis.disconnect();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

app.listen({ host: env.HOST, port: env.PORT }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
