import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const retired = (_request: FastifyRequest, reply: FastifyReply) =>
  reply.code(410).send({ error: 'Paper trading has been retired. Historical paper records are retained for audit; no positions or orders can be created.' });

export async function retiredTradingRoutes(app: FastifyInstance) {
  app.all('/api/v1/paper', retired);
  app.all('/api/v1/paper/*', retired);
  app.all('/api/v1/trader', retired);
  app.all('/api/v1/trader/*', retired);
  app.all('/api/v1/positions', retired);
  app.all('/api/v1/positions/*', retired);
}
