import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config';
import { getSupabaseClient, getSupabaseClientWithToken } from '../db.js';
import { WindowLimiter } from '../utils/limits';

type Guard = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
const adminDenialLimiter = new WindowLimiter(20, config.rateLimitWindowMs);

// Keep a rate-limited audit trail for role denials; admin MFA is not required by policy.
async function recordAdminDenial(request: FastifyRequest, action: 'admin.access_denied') {
  const actorId = request.authenticatedUserId;
  if (!actorId || !adminDenialLimiter.consume(actorId)) return;
  try {
    const { error } = await getSupabaseClient().rpc('admin_record_access_denial', { p_actor_id: actorId, p_action: action });
    if (error) request.log.warn('Admin access denial could not be recorded.');
  } catch {
    request.log.warn('Admin access denial audit service is unavailable.');
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    authenticatedUserId: string | null;
    accessToken: string | null;
  }
  interface FastifyInstance {
    requireAuth: Guard;
    requireAdmin: Guard;
  }
}

export function registerAuthGuards(app: FastifyInstance) {
  app.decorateRequest('authenticatedUserId', null);
  app.decorateRequest('accessToken', null);
  app.decorate('requireAuth', async (request: FastifyRequest, reply: FastifyReply) => {
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith('Bearer ')) {
      reply.code(401).send({ error: 'Authentication required' });
      return;
    }

    const accessToken = authorization.slice('Bearer '.length);
    try {
      const supabase = getSupabaseClientWithToken(accessToken);
      const { data: { user }, error } = await supabase.auth.getUser(accessToken);
      if (error || !user) {
        reply.code(401).send({ error: 'Invalid or expired session' });
        return;
      }
      request.authenticatedUserId = user.id;
      request.accessToken = accessToken;
    } catch {
      reply.code(503).send({ error: 'Authentication service unavailable' });
    }
  });
  app.decorate('requireAdmin', async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.authenticatedUserId || !request.accessToken) {
      await app.requireAuth(request, reply);
      if (reply.sent) return;
    }
    if (!request.authenticatedUserId || !request.accessToken) return;
    try {
      const supabase = getSupabaseClientWithToken(request.accessToken);
      const { data, error } = await supabase.from('profiles').select('role').eq('id', request.authenticatedUserId).maybeSingle();
      if (error || data?.role !== 'admin') {
        if (!error) await recordAdminDenial(request, 'admin.access_denied');
        reply.code(403).send({ error: 'Admin access required' });
        return;
      }
      // Preserve role-based authorization while allowing admin sessions at either assurance level.
    } catch {
      reply.code(503).send({ error: 'Authorization service unavailable' });
    }
  });
}
