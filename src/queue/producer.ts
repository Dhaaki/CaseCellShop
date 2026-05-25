import { Queue } from 'bullmq'
import { URL } from 'url'

const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379'

// Parse the Redis URL into host/port for BullMQ so it gets its own dedicated
// ioredis connection and never shares the cache client (which would crash once
// BullMQ puts it into blocked mode).
function getRedisConnection() {
  try {
    const url = new URL(REDIS_URL)
    return {
      host: url.hostname,
      port: parseInt(url.port || '6379', 10),
      password: url.password || undefined,
    }
  } catch {
    return { host: 'localhost', port: 6379 }
  }
}

export const orderQueue = new Queue('order-processing', {
  connection: getRedisConnection(),
})

export async function addOrderJob(orderId: string, correlationId: string): Promise<void> {
  await orderQueue.add('process-order', { orderId, correlationId }, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 1000 },
  })
}
