import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import { config } from './config.js';
import { getSupabaseClient } from './db';
import { marketIntelligenceScheduler } from './autonomy/market-intelligence';
import { decisionRoutes } from './routes/decisions';
import { marketRoutes } from './routes/market';
import { registerAuthGuards } from './middleware/fastify-auth';
import { marketAvailabilityRoutes } from './routes/market-availability';
import { signalRoutes } from './routes/signals';
import { opportunityRoutes } from './routes/opportunities';
import { retiredTradingRoutes } from './routes/retired-trading';
import { adminUserRoutes } from './routes/admin-users';
import { eventRoutes } from './routes/events';
import { newsRoutes } from './routes/news';
import { personalDataRoutes } from './routes/personal-data';
import { learningResearchRoutes } from './routes/learning-research';
import { coachContextRoutes } from './routes/coach-context';
import { mlRoutes } from './routes/ml';
import { registerLiveStream } from './live/register-stream';
import { readJsonSafe } from '../../shared/http';
import { isSupabaseServerKey } from './utils/supabase-server-key';
import { backtestRoutes } from './routes/backtests';
import { personalWorkspaceRoutes } from './routes/personal-workspace';
import { BacktestRunner } from './trader/backtest-runner';

// Allowed CORS origins from env, defaults to local dev
function allowedOrigins(): string[] {
  const configured = process.env.CORS_ORIGIN;
  if (!configured && process.env.NODE_ENV === 'production') throw new Error('CORS_ORIGIN must be set in production.');
  return (configured ?? 'http://localhost:5173').split(',').map((origin) => origin.trim()).filter(Boolean);
}

export type SchemaHealth = {
  ok: boolean;
  missing: string[];
  failure?: 'configuration' | 'access' | 'schema' | 'connection';
};

export async function readSchemaHealth(): Promise<SchemaHealth> {
  const missingConfig = [
    ...(!config.supabaseUrl ? ['SUPABASE_URL'] : []),
    ...(!config.supabaseServiceRoleKey ? ['SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY'] : []),
    ...(config.supabaseServiceRoleKey && !isSupabaseServerKey(config.supabaseServiceRoleKey)
      ? ['Supabase server key must be an sb_secret_ key or a service_role JWT']
      : []),
  ];
  if (missingConfig.length > 0) return { ok: false, missing: missingConfig, failure: 'configuration' };
  try {
    const { data, error } = await getSupabaseClient().rpc('verify_intelligence_schema');
    if (error) {
      const failure = error.code === '42501' ? 'access'
        : error.code === 'PGRST202' || error.code === '42883' ? 'schema'
          : 'connection';
      return {
        ok: false,
        missing: [error.code === '42501'
          ? 'database role cannot execute verify_intelligence_schema (check server key and RPC grants)'
          : error.code === 'PGRST202' || error.code === '42883'
            ? 'verify_intelligence_schema'
            : 'database access to verify_intelligence_schema'],
        failure,
      };
    }
    if (!data || typeof data !== 'object') return { ok: false, missing: ['verify_intelligence_schema response'], failure: 'schema' };
    const result = data as { ok?: boolean; missing?: string[] };
    return { ok: Boolean(result.ok), missing: result.missing ?? [], ...(result.ok ? {} : { failure: 'schema' as const }) };
  } catch { return { ok: false, missing: ['database connection or verify_intelligence_schema'], failure: 'connection' }; }
}

function schemaFailureMessage(schema: SchemaHealth): string {
  if (schema.failure === 'schema') {
    return `Database schema is incomplete or the PostgREST schema cache is stale: ${schema.missing.join(', ')}`;
  }
  return `Database readiness blocked (${schema.failure ?? 'unknown'}): ${schema.missing.join(', ')}`;
}

export function buildServer() {
  const app = Fastify({ logger: true });
  void app.register(helmet, {
    hsts: process.env.NODE_ENV === 'production'
      ? { maxAge: 31_536_000, includeSubDomains: true }
      : false,
  });
  void app.register(rateLimit, {
    global: false,
    hook: 'preHandler',
    max: config.marketRateLimitMax,
    timeWindow: config.rateLimitWindowMs,
    keyGenerator: (request) => request.authenticatedUserId ?? request.ip,
    onExceeded: (request) => request.log.warn({ userId: request.authenticatedUserId, route: request.routeOptions.url }, 'authenticated request rate limit exceeded'),
    errorResponseBuilder: () => ({ statusCode: 429, error: 'Too Many Requests', message: 'Too many requests. Please try again later.' }),
  });
  // Register CORS before route plugins so preflight and CORS hooks cover every API route.
  void app.register(cors, { origin: allowedOrigins() });
  registerAuthGuards(app);
  app.addHook('preHandler', async (request, reply) => {
    if (process.env.NODE_ENV !== 'test' && request.url.startsWith('/api/v1/backtests')) {
      const schema = await readSchemaHealth();
      if (!schema.ok) return reply.code(503).send({ error: schemaFailureMessage(schema) });
    }
  });
  const scheduler = marketIntelligenceScheduler;
  const backtestRunner = new BacktestRunner((message, detail) => app.log.warn({ detail }, message));

  void app.register(decisionRoutes, scheduler);
  void app.register(marketRoutes);
  void app.register(retiredTradingRoutes);
  void app.register(marketAvailabilityRoutes);
  void app.register(signalRoutes);
  void app.register(opportunityRoutes);
  void app.register(backtestRoutes);
  void app.register(coachContextRoutes);
  void app.register(mlRoutes);
  void app.register(adminUserRoutes);
  void app.register(eventRoutes);
  void app.register(newsRoutes);
  void app.register(personalDataRoutes);
  void app.register(personalWorkspaceRoutes);
  void app.register(learningResearchRoutes);
  registerLiveStream(app, allowedOrigins());
  const healthResponse = async () => ({
    status: 'ok', service: 'quantum-api', autonomy: scheduler.getSnapshot(), schema: await readSchemaHealth(),
  });
  app.get('/health', async () => ({ status: 'ok', service: 'quantum-api' }));
  app.get('/api/v1/me/health', { preHandler: app.requireAuth }, async (_request) => ({
    status: 'ok', service: 'quantum-api', autonomy: scheduler.getSnapshot(), schema: await readSchemaHealth(),
  }));
  app.get('/api/v1/system/health', { preHandler: app.requireAdmin }, healthResponse);
  return { app, scheduler, backtestRunner };
}

export async function startServer() {
  const { app, scheduler, backtestRunner } = buildServer();
  const port = Number(process.env.AUTONOMY_PORT ?? process.env.PORT ?? 8787);
  try {
    await app.listen({ port, host: '::' });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE') {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`);
        const { payload: health } = await readJsonSafe<{ service?: string }>(response);
        if (response.ok && health?.service === 'quantum-api') {
          console.log(`[server] Quantum API is already running on port ${port}.`);
          return { app, scheduler };
        }
      } catch {
        // The port is occupied by another service; preserve the original error below.
      }
    }
    throw error;
  }
  const schema = await readSchemaHealth();
  if (!schema.ok) app.log.error({ missing: schema.missing, failure: schema.failure }, 'Database readiness failed; intelligence and backtest workers are not started');
  if (process.env.NODE_ENV !== 'test' && schema.ok) {
    scheduler.start();
    backtestRunner.start();
  }
  const shutdown = async () => { scheduler.stop(); backtestRunner.stop(); await app.close(); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return { app, scheduler, backtestRunner };
}

if (process.env.NODE_ENV !== 'test') {
  void startServer();
}
