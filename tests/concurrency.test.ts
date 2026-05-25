import { describe, it, expect, beforeEach, vi } from 'vitest'
import { buildApp } from '../src/app'

// ---------------------------------------------------------------------------
// Shared in-memory state — reset in beforeEach
// ---------------------------------------------------------------------------
let stockStore: Record<string, number> = {}
let ordersStore: Record<string, any> = {}
let orderItemsStore: Record<string, any>[] = []

// The redis mock's key-value store must be accessible from tests so we can
// reset it between runs.  We keep it as a module-level object; the factory
// closure captures a reference to this exact object, so mutations from
// beforeEach are visible inside the mock.
const redisStore: Record<string, string> = {}

// ---------------------------------------------------------------------------
// Mock Redis client
// ---------------------------------------------------------------------------
vi.mock('../src/cache/client', () => {
  return {
    default: {
      get: (key: string) => Promise.resolve(redisStore[key] ?? null),
      set: (key: string, value: string, ...args: any[]) => {
        // Support SET key value NX  (set only if not exists)
        const flag = args[0]
        if (flag === 'NX') {
          if (redisStore[key] === undefined) {
            redisStore[key] = value
          }
        } else {
          redisStore[key] = value
        }
        return Promise.resolve('OK')
      },
      eval: async (script: string, numkeys: number, ...rest: string[]) => {
        // rest = [...keys, ...argv]
        // keys = rest[0..numkeys-1], argv = rest[numkeys..]
        const key = rest[0]
        const amount = parseInt(rest[numkeys], 10)
        const raw = redisStore[key]
        if (raw === undefined || raw === null) return -999
        const current = parseInt(raw, 10)
        if (isNaN(current)) return -999
        if (current < amount) return -1
        const newVal = current - amount
        redisStore[key] = String(newVal)
        return newVal
      },
      incrby: async (key: string, amount: number) => {
        const current = parseInt(redisStore[key] ?? '0', 10)
        const newVal = current + amount
        redisStore[key] = String(newVal)
        return newVal
      },
      decrby: async (key: string, amount: number) => {
        const current = parseInt(redisStore[key] ?? '0', 10)
        const newVal = current - amount
        redisStore[key] = String(newVal)
        return newVal
      },
      del: async (key: string) => {
        delete redisStore[key]
        return 1
      },
    },
  }
})

// ---------------------------------------------------------------------------
// Mock pg Pool
// ---------------------------------------------------------------------------
vi.mock('../src/db/client', () => {
  return {
    pool: {
      query: async (sql: string, params?: any[]) => {
        // Single product lookup (lazy-load stock into redis)
        if (sql.includes('FROM products WHERE id') && !sql.includes('ANY')) {
          const id = params?.[0]
          const stock = stockStore[id]
          if (stock === undefined) return { rows: [] }
          return { rows: [{ id, stock, price: '29.90' }] }
        }
        // Price check (pool-level, outside transaction)
        if (sql.includes('FROM products WHERE id = ANY')) {
          const ids: string[] = params?.[0] ?? []
          return { rows: ids.map(id => ({ id, price: '29.90' })) }
        }
        // Idempotency check
        if (sql.includes('FROM orders WHERE idempotency_key')) {
          const key = params?.[0]
          const order = Object.values(ordersStore).find((o: any) => o.idempotency_key === key)
          return { rows: order ? [order] : [] }
        }
        // UPDATE orders (failure path)
        if (sql.includes('UPDATE orders')) {
          return { rows: [] }
        }
        return { rows: [] }
      },
      connect: async () => ({
        query: async (sql: string, params?: any[]) => {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
            return { rows: [] }
          }
          // Price fetch inside transaction
          if (sql.includes('FROM products WHERE id = ANY')) {
            const ids: string[] = params?.[0] ?? []
            return { rows: ids.map(id => ({ id, price: '29.90' })) }
          }
          // INSERT order
          if (sql.includes('INSERT INTO orders')) {
            const id = crypto.randomUUID()
            const order = {
              id,
              idempotency_key: params?.[0],
              status: 'PENDING',
              total_price: params?.[2],
            }
            ordersStore[id] = order
            return { rows: [{ id }] }
          }
          // INSERT order_items
          if (sql.includes('INSERT INTO order_items')) {
            orderItemsStore.push({ order_id: params?.[0], product_id: params?.[1] })
            return { rows: [] }
          }
          return { rows: [] }
        },
        release: () => {},
      }),
    },
  }
})

// ---------------------------------------------------------------------------
// Mock BullMQ queue
// ---------------------------------------------------------------------------
vi.mock('../src/queue/producer', () => ({
  orderQueue: {},
  addOrderJob: async () => {},
}))

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('Concurrent checkout — overselling prevention', () => {
  const PRODUCT_ID = crypto.randomUUID()

  beforeEach(() => {
    // Reset DB-layer state
    stockStore = { [PRODUCT_ID]: 1 }
    ordersStore = {}
    orderItemsStore = []

    // Reset the redis store (clear all keys)
    for (const key of Object.keys(redisStore)) {
      delete redisStore[key]
    }
    // Pre-load stock into redis so the lazy-load path is skipped for this test.
    // This ensures all 5 concurrent requests race against the same in-memory
    // counter rather than triggering 5 concurrent DB reads.
    redisStore[`stock:${PRODUCT_ID}`] = '1'
  })

  it('allows only 1 of 5 concurrent requests to succeed', async () => {
    const app = await buildApp({ logger: false })

    const makeRequest = (idempotencyKey: string) =>
      app.inject({
        method: 'POST',
        url: '/checkout',
        headers: {
          'x-idempotency-key': idempotencyKey,
          'x-correlation-id': crypto.randomUUID(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
        }),
      })

    // Fire 5 concurrent requests with different idempotency keys
    const results = await Promise.all([
      makeRequest(crypto.randomUUID()),
      makeRequest(crypto.randomUUID()),
      makeRequest(crypto.randomUUID()),
      makeRequest(crypto.randomUUID()),
      makeRequest(crypto.randomUUID()),
    ])

    const statuses = results.map(r => r.statusCode)
    const successCount = statuses.filter(s => s === 202).length
    const failureCount = statuses.filter(s => s === 422).length

    expect(successCount).toBe(1)
    expect(failureCount).toBe(4)
    expect(successCount + failureCount).toBe(5)

    await app.close()
  })
})
