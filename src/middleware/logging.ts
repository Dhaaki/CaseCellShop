import { FastifyPluginAsync } from 'fastify'
import { randomUUID } from 'crypto'

declare module 'fastify' {
  interface FastifyRequest {
    requestId: string
    correlationId: string
  }
}

export const loggingMiddleware: FastifyPluginAsync = async (app) => {
  app.addHook('onRequest', async (request) => {
    request.requestId = (request.headers['x-request-id'] as string) ?? randomUUID()
    request.correlationId = (request.headers['x-correlation-id'] as string) ?? randomUUID()
    // Attach child logger with context
    request.log = request.log.child({
      requestId: request.requestId,
      correlationId: request.correlationId,
    })
  })
}
