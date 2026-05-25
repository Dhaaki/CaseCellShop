import { Worker, Job } from 'bullmq'
import { pool } from '../db/client'
import { metrics } from '../metrics/index'
import pino from 'pino'

const logger = pino({ name: 'erp-worker' })

interface OrderJob {
  orderId: string
  correlationId: string
}

// Simulate ERP faturamento — 1.5s delay, 20% failure rate
async function simulateERPFaturamento(orderId: string, correlationId: string): Promise<void> {
  const jobLogger = logger.child({ orderId, correlationId })
  jobLogger.info('Calling ERP faturamento...')
  await new Promise(resolve => setTimeout(resolve, 1500))
  if (Math.random() < 0.2) {
    throw new Error('ERP faturamento failed (simulated transient error)')
  }
  jobLogger.info('ERP faturamento succeeded')
}

export function startWorker(): Worker {
  const worker = new Worker<OrderJob>(
    'order-processing',
    async (job: Job<OrderJob>) => {
      const { orderId, correlationId } = job.data
      const jobLogger = logger.child({ orderId, correlationId, jobId: job.id, attempt: job.attemptsMade + 1 })

      jobLogger.info('Processing order job')

      // Update status to PROCESSING
      await pool.query("UPDATE orders SET status = 'PROCESSING', updated_at = now() WHERE id = $1", [orderId])

      // Call ERP with timing
      const start = Date.now()
      try {
        await simulateERPFaturamento(orderId, correlationId)
        const durationSeconds = (Date.now() - start) / 1000
        metrics.erp_integration_duration_seconds.observe(durationSeconds)

        // Mark as COMPLETED
        await pool.query("UPDATE orders SET status = 'COMPLETED', updated_at = now() WHERE id = $1", [orderId])
        jobLogger.info({ durationSeconds }, 'Order completed successfully')
      } catch (err) {
        const durationSeconds = (Date.now() - start) / 1000
        metrics.erp_integration_duration_seconds.observe(durationSeconds)

        // Check if this was the last attempt
        const maxAttempts = job.opts.attempts ?? 3
        const isLastAttempt = job.attemptsMade + 1 >= maxAttempts

        if (isLastAttempt) {
          jobLogger.error({ err }, 'ERP faturamento failed after all retry attempts — marking order as FAILED')
          await pool.query("UPDATE orders SET status = 'FAILED', updated_at = now() WHERE id = $1", [orderId])
        } else {
          jobLogger.warn({ err, attempt: job.attemptsMade + 1, maxAttempts }, 'ERP faturamento failed, will retry')
        }

        throw err  // re-throw so BullMQ handles retry
      }
    },
    {
      connection: (() => {
        const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379'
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
      })(),
      concurrency: 5,
    }
  )

  worker.on('failed', (job, err) => {
    if (job) {
      logger.error({ err, orderId: job.data.orderId, jobId: job.id }, 'Job permanently failed')
    }
  })

  worker.on('completed', (job) => {
    logger.info({ orderId: job.data.orderId, jobId: job.id }, 'Job completed')
  })

  logger.info('ERP worker started')
  return worker
}
