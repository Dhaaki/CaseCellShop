import { describe, it, expect, beforeEach, vi } from 'vitest'
import { buildApp } from '../src/app'

// ---------------------------------------------------------------------------
// Shared in-memory state — reset in beforeEach
// ---------------------------------------------------------------------------
let ordersStore: Record<string, any> = {}
let orderItemsStore: any[] = []

// Module-level redis store so beforeEach can reset it.
const redisStore: Record<string, string> = {}

// Fixed product used across tests
const PRODUCT_ID = crypto.randomUUID()

// ---------------------------------------------------------------------------
// Mock Redis client
// ---------------------------------------------------------------------------
vi.mock('../src/cache/client', () => {
  return {
    default: {
      get: (key: string) => Promise.resolve(redisStore[key] ?? null),
      set: (key: string, value: string, ...args: any[]) => {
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
vi.mock('../src/db/client', () => ({
  pool: {
    query: async (sql: string, params?: any[]) => {
      // Single product lookup (stock lazy-load)
      if (sql.includes('FROM products WHERE id') && !sql.includes('ANY')) {
        return { rows: [{ id: params?.[0], stock: 10, price: '29.90' }] }
      }
      // Price check (pool-level)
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
      // UPDATE orders (failure recovery path)
      if (sql.includes('UPDATE orders')) {
        return { rows: [] }
      }
      return { rows: [] }
    },
    connect: async () => ({
      query: async (sql: string, params?: any[]) => {
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] }
        // Price fetch inside transaction
        if (sql.includes('FROM products WHERE id = ANY')) {
          return { rows: (params?.[0] ?? []).map((id: string) => ({ id, price: '29.90' })) }
        }
        // INSERT order
        if (sql.includes('INSERT INTO orders')) {
          const id = crypto.randomUUID()
          ordersStore[id] = {
            id,
            idempotency_key: params?.[0],
            status: 'PENDING',
            total_price: params?.[2],
          }
          return { rows: [{ id }] }
        }
        // INSERT order_items
        if (sql.includes('INSERT INTO order_items')) {
          orderItemsStore.push({})
          return { rows: [] }
        }
        return { rows: [] }
      },
      release: () => {},
    }),
  },
}))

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
describe('Idempotent checkout', () => {
  const IDEMPOTENCY_KEY = crypto.randomUUID()

  beforeEach(() => {
    ordersStore = {}
    orderItemsStore = []

    // Clear and pre-seed redis with stock so requests don't go to DB path
    for (const key of Object.keys(redisStore)) {
      delete redisStore[key]
    }
    redisStore[`stock:${PRODUCT_ID}`] = '10'
  })

  it('second request with same idempotency key returns the same order without creating a new one', async () => {
    const app = await buildApp({ logger: false })

    const makeRequest = () =>
      app.inject({
        method: 'POST',
        url: '/checkout',
        headers: {
          'x-idempotency-key': IDEMPOTENCY_KEY,
          'x-correlation-id': crypto.randomUUID(),
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          items: [{ productId: PRODUCT_ID, quantity: 1 }],
        }),
      })

    // First request — should create the order
    const first = await makeRequest()
    expect(first.statusCode).toBe(202)
    const firstBody = JSON.parse(first.body)
    expect(firstBody.orderId).toBeDefined()
    expect(firstBody.status).toBe('PENDING')

    // Second request — same idempotency key, should return same order
    const second = await makeRequest()
    expect(second.statusCode).toBe(202)
    const secondBody = JSON.parse(second.body)

    // Same orderId returned
    expect(secondBody.orderId).toBe(firstBody.orderId)

    // Only 1 order in the store
    expect(Object.keys(ordersStore).length).toBe(1)

    await app.close()
  })
})
