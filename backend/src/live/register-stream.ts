import type { FastifyInstance } from 'fastify';
import { config } from '../config';
import { WindowLimiter } from '../utils/limits';
import { configuredTwelveDataFeed } from './twelvedata-feed';
import { BinanceUsFeed } from './binanceus-feed';
import { createFeedRouter } from './feed-router';
import { StreamGateway } from './stream-gateway';
import { TicketStore } from './stream-tickets';
import type { LiveFeed } from './types';

let activeGateway: StreamGateway | undefined;

export function getLiveFeedDiagnostics() {
  return activeGateway?.feedDiagnostics() ?? null;
}

export function registerLiveStream(app: FastifyInstance, allowedOrigins: readonly string[]): void {
  const live = config.liveFeed;
  const twelveDataFeed = live.enabled ? configuredTwelveDataFeed(live.twelveData.maxSymbols, live.staleMs) : undefined;
  // One server-owned Twelve Data feed shares the process-level gateway and stays off unless opted in.
  const feeds: LiveFeed[] = live.enabled ? [new BinanceUsFeed(), ...(twelveDataFeed ? [twelveDataFeed] : [])] : [];
  const tickets = new TicketStore(live.gateway.ticketTtlMs);
  const gateway = new StreamGateway({
    feeds,
    router: createFeedRouter(feeds),
    tickets,
    allowedOrigins,
    maxClients: live.maxClients,
    maxConnectionsPerUser: live.gateway.maxConnectionsPerUser,
    maxSubscriptions: live.gateway.maxSubscriptions,
    maxMessageBytes: live.gateway.maxMessageBytes,
    maxBufferedBytes: live.gateway.maxBufferedBytes,
    maxConnectionMs: live.gateway.maxConnectionMs,
    staleMs: live.staleMs,
  });
  const ticketLimiter = new WindowLimiter(live.gateway.ticketRateLimitMax, config.rateLimitWindowMs);
  activeGateway = gateway;

  app.post('/api/v1/stream/ticket', { preHandler: app.requireAuth }, async (request, reply) => {
    const userId = request.authenticatedUserId;
    if (!userId) return reply.code(401).send({ error: 'Authentication required' });
    if (!ticketLimiter.consume(userId)) return reply.code(429).send({ error: 'Too many stream tickets requested.' });
    return tickets.issue(userId);
  });

  gateway.attach(app.server);
  app.addHook('onClose', async () => {
    if (activeGateway === gateway) activeGateway = undefined;
    await gateway.close();
  });
}

// Expose only the selected symbol's last tick timestamp, never feed credentials or provider payloads.
export function getSymbolLiveTickAt(symbol: string, now = Date.now()): number | null {
  return activeGateway?.symbolLastLiveTickAt(symbol, now) ?? null;
}
