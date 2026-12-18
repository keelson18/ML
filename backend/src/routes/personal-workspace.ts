import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { getSupabaseClientWithToken } from '../db';
import { getMarket } from '../../../src/lib/markets';
import { providerSupport } from '../../../src/lib/marketCapabilities';
import { config } from '../config';

const watchlistSchema = z.object({
  symbols: z.array(z.string().regex(/^[A-Z0-9._-]{1,20}$/)).max(50),
}).strict();

const preferencesSchema = z.object({
  theme: z.enum(['light', 'dark']).optional(),
  notifications: z.object({
    marketAlerts: z.boolean(),
    news: z.boolean(),
  }).strict().optional(),
}).strict();

export async function personalWorkspaceRoutes(app: FastifyInstance) {
  app.get('/api/v1/me/preferences', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { data, error } = await client.from('user_preferences').select('theme,notifications').maybeSingle();
    if (error) return reply.code(503).send({ error: 'User preferences are unavailable.' });
    const notifications = data?.notifications as { marketAlerts?: unknown; news?: unknown } | null;
    return {
      theme: data?.theme === 'light' ? 'light' : 'dark',
      notifications: {
        marketAlerts: typeof notifications?.marketAlerts === 'boolean' ? notifications.marketAlerts : true,
        news: typeof notifications?.news === 'boolean' ? notifications.news : false,
      },
    };
  });

  app.put('/api/v1/me/preferences', { preHandler: app.requireAuth, config: { rateLimit: { max: 20, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    if (!request.authenticatedUserId || !request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const parsed = preferencesSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid user preferences.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const current = await client.from('user_preferences').select('theme,notifications').maybeSingle();
    if (current.error) return reply.code(503).send({ error: 'User preferences could not be loaded.' });
    const oldNotifications = current.data?.notifications as { marketAlerts?: boolean; news?: boolean } | null;
    const notifications = parsed.data.notifications ?? {
      marketAlerts: oldNotifications?.marketAlerts ?? true,
      news: oldNotifications?.news ?? false,
    };
    const { error } = await client.from('user_preferences').upsert({
      user_id: request.authenticatedUserId,
      theme: parsed.data.theme ?? (current.data?.theme === 'light' ? 'light' : 'dark'),
      notifications,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) return reply.code(503).send({ error: 'User preferences could not be saved.' });
    return { theme: parsed.data.theme ?? (current.data?.theme === 'light' ? 'light' : 'dark'), notifications };
  });

  app.get('/api/v1/me/watchlist', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { data, error } = await client.from('user_watchlists').select('symbols').maybeSingle();
    if (error) return reply.code(503).send({ error: 'Watchlist is unavailable.' });
    return { symbols: Array.isArray(data?.symbols) ? data.symbols : [] };
  });

  app.put('/api/v1/me/watchlist', { preHandler: app.requireAuth, config: { rateLimit: { max: 30, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    if (!request.authenticatedUserId || !request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const parsed = watchlistSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid watchlist.' });
    const symbols = [...new Set(parsed.data.symbols)];
    const invalid = symbols.filter((symbol) => {
      const market = getMarket(symbol);
      return !market || !providerSupport(market).supported;
    });
    if (invalid.length) return reply.code(400).send({ error: `Unsupported watchlist symbols: ${invalid.join(', ')}` });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { error } = await client.from('user_watchlists').upsert({
      user_id: request.authenticatedUserId,
      symbols,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) return reply.code(503).send({ error: 'Watchlist could not be saved.' });
    return { symbols };
  });

  app.get('/api/v1/me/notifications', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const limit = z.coerce.number().int().min(1).max(100).safeParse((request.query as { limit?: unknown }).limit);
    const client = getSupabaseClientWithToken(request.accessToken);
    const { data, error } = await client.from('in_app_notifications')
      .select('id,notification_type,title,body,href,created_at,read_at')
      .order('created_at', { ascending: false })
      .limit(limit.success ? limit.data : 25);
    if (error) return reply.code(503).send({ error: 'Notifications are unavailable.' });
    return { notifications: data ?? [] };
  });

  app.post<{ Params: { id: string } }>('/api/v1/me/notifications/:id/read', { preHandler: app.requireAuth, config: { rateLimit: { max: 60, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const id = z.string().uuid().safeParse(request.params.id);
    if (!id.success) return reply.code(400).send({ error: 'Invalid notification identifier.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { error } = await client.from('in_app_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id.data)
      .is('read_at', null);
    if (error) return reply.code(503).send({ error: 'Notification could not be marked read.' });
    return { read: true };
  });
}
