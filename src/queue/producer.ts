import { Queue } from 'bullmq';
import redis from '../cache/client';

export const orderQueue = new Queue('order-processing', {
  connection: redis,
});

export async function addOrderJob(orderId: string, correlationId: string): Promise<void> {
  await orderQueue.add('process-order', { orderId, correlationId });
}
