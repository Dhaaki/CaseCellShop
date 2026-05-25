import Redis from 'ioredis';

const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379', {
  retryStrategy(attempt: number): number {
    return Math.min(attempt * 100, 3000);
  },
});

redis.on('connect', () => {
  console.error('[redis] connected');
});

redis.on('error', (err: Error) => {
  console.error('[redis] error', err);
});

redis.on('reconnecting', () => {
  console.error('[redis] reconnecting');
});

export default redis;
