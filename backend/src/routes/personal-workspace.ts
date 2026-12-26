import { Buffer } from 'node:buffer';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { getSupabaseClient, getSupabaseClientWithToken } from '../db';
import { getMarket } from '../../../src/lib/markets';
import { providerSupport } from '../../../src/lib/marketCapabilities';
import { config } from '../config';

const watchlistSchema = z.object({
  symbols: z.array(z.string().regex(/^[A-Z0-9._-]{1,20}$/)).max(50),
}).strict();

const avatarSchema = z.object({
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  data: z.string().min(1).max(2_800_000),
}).strict();

const preferencesSchema = z.object({
  theme: z.enum(['light', 'dark']).optional(),
  notifications: z.object({
    marketAlerts: z.boolean(),
    news: z.boolean(),
  }).strict().optional(),
}).strict();

export async function personalWorkspaceRoutes(app: FastifyInstance) {
  app.post('/api/v1/me/avatar', {
    bodyLimit: 2_900_000,
    preHandler: app.requireAuth,
    config: { rateLimit: { max: 5, timeWindow: 60 * 60 * 1000 } },
  }, async (request, reply) => {
    if (!request.authenticatedUserId || !request.accessToken) {
      return reply.code(401).send({ error: 'Authentication required.' });
    }
    const parsed = avatarSchema.safeParse(request.body);
    if (!parsed.success || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(parsed.data?.data ?? '')) {
      return reply.code(400).send({ error: 'Invalid profile image.' });
    }
    const bytes = Buffer.from(parsed.data.data, 'base64');
    if (bytes.length > 2 * 1024 * 1024 || bytes.toString('base64') !== parsed.data.data) {
      return reply.code(400).send({ error: 'Profile image must be no larger than 2 MB.' });
    }
    const { contentType } = parsed.data;
    const validImage = contentType === 'image/jpeg'
      ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : contentType === 'image/png'
        ? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).equals(bytes.subarray(0, 8))
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    if (!validImage) return reply.code(400).send({ error: 'The selected file does not match its image type.' });

    const extension = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/')[1];
    const objectPath = `${request.authenticatedUserId}/profile.${extension}`;
    const storage = getSupabaseClient().storage.from('avatars');
    const { error: uploadError } = await storage.upload(objectPath, bytes, {
      upsert: true,
      contentType,
      cacheControl: '3600',
    });
    if (uploadError) return reply.code(503).send({ error: 'Profile image could not be stored.' });

    const { data, error: profileError } = await getSupabaseClientWithToken(request.accessToken)
      .from('profiles')
      .update({ avatar_url: objectPath })
      .eq('id', request.authenticatedUserId)
      .select('id')
      .maybeSingle();
    if (profileError || !data) {
      // Do not remove objectPath here: with the stable per-user filename it may
      // already be the account's previously linked avatar.
      return reply.code(503).send({ error: 'Profile image could not be linked to your account.' });
    }
    return { avatarUrl: objectPath };
  });
  app.get('/api/v1/me/preferences', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.authenticatedUserId || !request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { data, error } = await client.from('user_preferences').select('theme,notifications')
      .eq('user_id', request.authenticatedUserId).maybeSingle();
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
    // Upsert only the fields supplied by this request. Reading the whole row and
    // writing it back could overwrite a concurrent theme/notification update.
    const { data, error } = await client.from('user_preferences').upsert({
      user_id: request.authenticatedUserId,
      ...parsed.data,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' }).select('theme,notifications').single();
    if (error || !data) return reply.code(503).send({ error: 'User preferences could not be saved.' });
    const notifications = data.notifications as { marketAlerts: boolean; news: boolean };
    return { theme: data.theme, notifications };
  });

  app.get('/api/v1/me/watchlist', { preHandler: app.requireAuth }, async (request, reply) => {
    if (!request.authenticatedUserId || !request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { data, error } = await client.from('user_watchlists').select('symbols')
      .eq('user_id', request.authenticatedUserId).maybeSingle();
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
    if (!request.authenticatedUserId || !request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const limit = z.coerce.number().int().min(1).max(100).safeParse((request.query as { limit?: unknown }).limit);
    const client = getSupabaseClientWithToken(request.accessToken);
    const { data, error } = await client.from('in_app_notifications')
      .select('id,notification_type,title,body,href,created_at,read_at')
      .eq('user_id', request.authenticatedUserId)
      .order('created_at', { ascending: false })
      .limit(limit.success ? limit.data : 25);
    if (error) return reply.code(503).send({ error: 'Notifications are unavailable.' });
    return { notifications: data ?? [] };
  });

  app.post<{ Params: { id: string } }>('/api/v1/me/notifications/:id/read', { preHandler: app.requireAuth, config: { rateLimit: { max: 60, timeWindow: config.rateLimitWindowMs } } }, async (request, reply) => {
    if (!request.authenticatedUserId || !request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const id = z.string().uuid().safeParse(request.params.id);
    if (!id.success) return reply.code(400).send({ error: 'Invalid notification identifier.' });
    const client = getSupabaseClientWithToken(request.accessToken);
    const { error } = await client.from('in_app_notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id.data)
      .eq('user_id', request.authenticatedUserId)
      .is('read_at', null);
    if (error) return reply.code(503).send({ error: 'Notification could not be marked read.' });
    return { read: true };
  });
}
