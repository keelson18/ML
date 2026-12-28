import type { FastifyInstance, FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { getMarket, isSupportedProductMarket } from '../../../src/lib/markets';
import { isMarketAccessBlocked } from '../services/marketRestrictions';
import { fetchMarketData, isTimeframe, MarketDataProviderError } from '../services/marketDataService';
import { TIMEFRAMES, type MLPrediction } from '../../../src/lib/types';
import { config } from '../config.js';
import { fetchMLPrediction, MLPredictionServiceError } from '../services/mlPredictionService';
import { getSupabaseClient } from '../db';
import { evaluateModelApproval } from '../../../shared/ml-approval.js';
import { readJsonSafe } from '../../../shared/http.js';
import { resolveSpreadRate, traderConfig } from '../trader/config';
import { FEATURE_SCHEMA_OHLCV_V1 } from '../../../shared/ml-multiclass.js';
import { MTF_FEATURE_SCHEMA_V1, requiredMtfTimeframes } from '../../../shared/ml-mtf-features.js';

interface PredictionRequest {
  pair?: unknown;
  timeframe?: unknown;
}

const validTimeframes = new Set<string>(TIMEFRAMES.map(({ value }) => value));

export async function mlRoutes(app: FastifyInstance) {
  app.get<{ Params: { symbol: string; timeframe: string } }>(
    '/api/v1/admin/ml/models/:symbol/:timeframe/status',
    { preHandler: app.requireAdmin },
    async (request, reply) => {
      const { symbol, timeframe } = request.params;
      const market = getMarket(symbol);
      if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !market || !isSupportedProductMarket(market) || !isTimeframe(timeframe)) {
        return reply.code(400).send({ error: 'A supported symbol and timeframe are required.' });
      }
      try {
        const client = getSupabaseClient();
        const { data: history, error: historyError } = await client.from('ml_model_deployment_events')
          .select('id,model_version,action,reason,actor_id,created_at')
          .eq('symbol', symbol).eq('timeframe', timeframe)
          .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(20);
        if (historyError) return reply.code(503).send({ error: 'Model deployment history is unavailable.' });
        const activeEvent = history?.[0] ?? null;
        const expectedFeatureSchema = requiredMtfTimeframes(timeframe).length
          ? MTF_FEATURE_SCHEMA_V1 : FEATURE_SCHEMA_OHLCV_V1;
        const artifactFields = 'symbol,timeframe,version,trained_at,data_start,data_end,dataset_id,training_metrics,test_metrics,momentum_baseline_accuracy,no_edge,prediction_schema_version,feature_schema_version,class_mapping,prediction_horizon,algorithm,model_family,approval_state,calibrated,calibration_method,calibration_sample_count,cost_assumptions';
        const loadArtifact = async (version: string) => client.from('ml_model_artifacts')
          .select(artifactFields).eq('symbol', symbol).eq('timeframe', timeframe).eq('version', version).maybeSingle();
        let activeArtifact: Record<string, unknown> | null = null;
        if (activeEvent?.model_version) {
          const { data, error } = await loadArtifact(activeEvent.model_version);
          if (error || !data) return reply.code(503).send({ error: 'The active model artifact is unavailable.' });
          activeArtifact = data as Record<string, unknown>;
        }
        const { data: candidateRows, error: candidateError } = await client.from('ml_model_artifacts')
          .select(artifactFields).eq('symbol', symbol).eq('timeframe', timeframe)
          .eq('feature_schema_version', expectedFeatureSchema).eq('prediction_schema_version', 'prediction-v2')
          .eq('model_family', 'softmax-regression-v2').in('approval_state', ['candidate', 'no_edge'])
          .order('trained_at', { ascending: false }).limit(5);
        if (candidateError) return reply.code(503).send({ error: 'Candidate model evidence is unavailable.' });
        const compactArtifact = (artifact: Record<string, unknown> | null) => {
          if (!artifact) return null;
          const test = artifact.test_metrics && typeof artifact.test_metrics === 'object'
            ? artifact.test_metrics as Record<string, unknown> : {};
          const approval = evaluateModelApproval(artifact);
          return {
            version: artifact.version,
            trainedAt: artifact.trained_at,
            dataRange: { start: artifact.data_start, end: artifact.data_end },
            trainingDatasetId: artifact.dataset_id,
            edgeStatus: artifact.no_edge === true ? 'no-edge' : artifact.approval_state,
            calibrated: artifact.calibrated === true,
            calibrationMethod: artifact.calibration_method ?? null,
            calibrationSamples: artifact.calibration_sample_count ?? null,
            testMetrics: {
              accuracy: test.accuracy ?? null, macroF1: test.macroF1 ?? null, samples: test.samples ?? null,
              brierScore: test.brierScore ?? null, logLoss: test.logLoss ?? null,
              expectedNetReturnPct: test.expectedNetReturnPct ?? null,
              expectedNetReturnSamples: test.expectedNetReturnSamples ?? null,
              regimeMetrics: test.regimeMetrics ?? {},
              baselineComparison: test.baselineComparison ?? null,
              majorityBaselineComparison: test.majorityBaselineComparison ?? null,
            },
            costAssumptions: artifact.cost_assumptions ?? null,
            approval: { approved: approval.approved, blockers: approval.blockers },
          };
        };
        const candidates = (candidateRows ?? []).map((row) => compactArtifact(row as Record<string, unknown>));
        const active = compactArtifact(activeArtifact);
        return {
          symbol, timeframe, horizon: 5,
          activeDeployment: activeEvent ? {
            version: activeEvent.model_version, action: activeEvent.action,
            deployedAt: activeEvent.created_at, reason: activeEvent.reason,
          } : null,
          activeModel: active,
          latestCandidate: candidates.find((candidate) => candidate?.version !== activeEvent?.model_version) ?? null,
          candidates,
          history: (history ?? []).map((event) => ({
            id: event.id, version: event.model_version, action: event.action,
            reason: event.reason, actorId: event.actor_id, occurredAt: event.created_at,
          })),
          generatedAt: new Date().toISOString(),
        };
      } catch (error) {
        request.log.error({ symbol, timeframe, reason: error instanceof Error ? error.message : 'unknown' }, 'admin ML status failed');
        return reply.code(503).send({ error: 'Model status is temporarily unavailable.' });
      }
    },
  );
  app.post<{ Params: { symbol: string; timeframe: string }; Body: { reason?: unknown; confirmCostAssumptions?: unknown } }>(
    '/api/v1/admin/ml/models/:symbol/:timeframe/retrain',
    { preHandler: app.requireAdmin },
    async (request, reply) => {
      const { symbol, timeframe } = request.params;
      const reason = typeof request.body?.reason === 'string' ? request.body.reason.trim() : '';
      if (request.body?.confirmCostAssumptions !== true) {
        return reply.code(400).send({ error: 'Explicitly confirm that the configured per-symbol spread, commission and slippage match the intended execution venue before retraining.' });
      }
      const market = getMarket(symbol);
      if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !market || !isSupportedProductMarket(market) || !isTimeframe(timeframe)
        || reason.length < 3 || reason.length > 300) {
        return reply.code(400).send({ error: 'A supported symbol, timeframe and 3–300 character retraining reason are required.' });
      }
      const feeRatePerSide = traderConfig.FEE_RATES_JSON[symbol];
      const slippageRatePerSide = traderConfig.SLIPPAGE_RATES_JSON[symbol];
      if (feeRatePerSide === undefined || slippageRatePerSide === undefined) {
        return reply.code(422).send({ error: 'Configure explicit per-symbol commission and slippage rates before cost-aware retraining.' });
      }
      try {
        const series = await fetchMarketData(symbol, timeframe, 2);
        const latestClose = series.candles.at(-1)?.close;
        if (series.stale || !Number.isFinite(latestClose) || !latestClose || latestClose <= 0) {
          return reply.code(503).send({ error: 'A fresh positive market reference price is required to resolve the configured spread.' });
        }
        const spread = resolveSpreadRate(symbol, latestClose);
        if (!spread.configured) {
          return reply.code(422).send({ error: 'Configure an explicit per-symbol full bid/ask spread before cost-aware retraining.' });
        }
        if (!config.supabaseUrl || !config.supabaseAnonKey || config.mlServiceApiKey.trim().length < 32) {
          return reply.code(503).send({ error: 'Protected ML retraining is not configured on the server.' });
        }
        const response = await fetch(config.supabaseUrl.replace(/\/$/, '') + '/functions/v1/ml-predict/retrain', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            apikey: config.supabaseAnonKey,
            Authorization: 'Bearer ' + config.supabaseAnonKey,
            'x-api-key': config.mlServiceApiKey.trim(),
          },
          body: JSON.stringify({
            pair: symbol,
            timeframe,
            retrainReason: reason,
            executionCosts: { feeRatePerSide, spreadRateRoundTrip: spread.spreadRate, slippageRatePerSide },
          }),
          signal: AbortSignal.timeout(120_000),
        });
        const { payload } = await readJsonSafe<{ ok?: boolean; version?: string; error?: string; metrics?: unknown }>(response);
        if (!response.ok) return reply.code(response.status).send({ error: payload?.error ?? 'Cost-aware model retraining failed.' });
        return { ...payload, symbol, timeframe, reason, costEvidence: { feeRatePerSide, spreadRateRoundTrip: spread.spreadRate, slippageRatePerSide, source: 'admin-confirmed-per-symbol-server-configuration' } };
      } catch (error) {
        request.log.error({ symbol, timeframe, reason: error instanceof Error ? error.message : 'unknown' }, 'admin ML retraining failed');
        return reply.code(502).send({ error: 'Cost-aware ML retraining is unavailable.' });
      }
    },
  );

  app.post<{ Params: { symbol: string; timeframe: string; version: string }; Body: { reason?: unknown } }>(
    '/api/v1/admin/ml/models/:symbol/:timeframe/:version/approve',
    { preHandler: app.requireAdmin },
    async (request, reply) => {
      const { symbol, timeframe, version } = request.params;
      const reason = typeof request.body?.reason === 'string' ? request.body.reason.trim() : '';
      const market = getMarket(symbol);
      if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !market || !isSupportedProductMarket(market) || !isTimeframe(timeframe)
        || !/^[A-Za-z0-9._-]{1,100}$/.test(version) || reason.length < 3 || reason.length > 300) {
        return reply.code(400).send({ error: 'A valid symbol, timeframe, model version and 3–300 character reason are required.' });
      }
      try {
        const client = getSupabaseClient();
        const { data: artifact, error: artifactError } = await client.from('ml_model_artifacts').select('*')
          .eq('symbol', symbol).eq('timeframe', timeframe).eq('version', version).maybeSingle();
        if (artifactError) return reply.code(503).send({ error: 'Model artifact could not be loaded.' });
        if (!artifact) return reply.code(404).send({ error: 'Model artifact not found.' });
        const expectedFeatureSchema = requiredMtfTimeframes(timeframe).length
          ? MTF_FEATURE_SCHEMA_V1 : FEATURE_SCHEMA_OHLCV_V1;
        if (artifact.algorithm !== 'softmax-regression-v2' || artifact.prediction_schema_version !== 'prediction-v2'
          || artifact.model_family !== 'softmax-regression-v2' || artifact.approval_state !== 'candidate'
          || artifact.feature_schema_version !== expectedFeatureSchema || artifact.prediction_horizon !== 5
          || JSON.stringify(artifact.class_mapping) !== JSON.stringify(['SELL', 'NO_TRADE', 'BUY'])) {
          return reply.code(409).send({ error: 'Only a compatible candidate model can be approved.' });
        }
        const approval = evaluateModelApproval(artifact);
        if (!approval.approved) return reply.code(422).send({ error: 'Model has not met the approval requirements.', blockers: approval.blockers });
        const { data: current, error: currentError } = await client.from('ml_model_deployment_events')
          .select('model_version').eq('symbol', symbol).eq('timeframe', timeframe)
          .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
        if (currentError) return reply.code(503).send({ error: 'Current model deployment could not be checked.' });
        if (current?.model_version === version) return reply.code(409).send({ error: 'This model version is already active.' });
        const { error: insertError } = await client.rpc('record_ml_model_deployment_event', {
          p_symbol: symbol, p_timeframe: timeframe, p_model_version: version, p_action: 'approve',
          p_reason: reason, p_actor_id: request.authenticatedUserId!,
          p_expected_active_version: current?.model_version ?? null,
        });
        if (insertError) {
          request.log.error({ code: insertError.code }, 'ML model approval event could not be recorded');
          const changed = insertError.message?.includes('changed; refresh and retry');
          return reply.code(changed ? 409 : 503).send({ error: changed ? 'The active model changed during approval. Refresh and try again.' : 'Model approval could not be recorded.' });
        }
        return { activated: true, symbol, timeframe, version, action: 'approve', reason, approvalEvidence: 'verified' };
      } catch {
        return reply.code(503).send({ error: 'Model approval service is unavailable.' });
      }
    },
  );

  app.post<{ Params: { symbol: string; timeframe: string }; Body: { reason?: unknown } }>(
    '/api/v1/admin/ml/models/:symbol/:timeframe/rollback',
    { preHandler: app.requireAdmin },
    async (request, reply) => {
      const { symbol, timeframe } = request.params;
      const reason = typeof request.body?.reason === 'string' ? request.body.reason.trim() : '';
      const market = getMarket(symbol);
      if (!/^[A-Z0-9]{2,20}$/.test(symbol) || !market || !isSupportedProductMarket(market) || !isTimeframe(timeframe)
        || reason.length < 3 || reason.length > 300) {
        return reply.code(400).send({ error: 'A valid symbol, timeframe and 3–300 character reason are required.' });
      }
      try {
        const client = getSupabaseClient();
        const { data: history, error: historyError } = await client.from('ml_model_deployment_events')
          .select('model_version').eq('symbol', symbol).eq('timeframe', timeframe)
          .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(2);
        if (historyError) return reply.code(503).send({ error: 'Model deployment history could not be loaded.' });
        if (!history || history.length < 2) return reply.code(409).send({ error: 'No previous deployment is available to roll back to.' });
        const currentVersion = history[0]!.model_version;
        const previousVersion = history[1]!.model_version;
        const { data: previousArtifact, error: artifactError } = await client.from('ml_model_artifacts').select('*')
          .eq('symbol', symbol).eq('timeframe', timeframe).eq('version', previousVersion).maybeSingle();
        if (artifactError) return reply.code(503).send({ error: 'Previous model artifact could not be loaded.' });
        const expectedFeatureSchema = requiredMtfTimeframes(timeframe).length
          ? MTF_FEATURE_SCHEMA_V1 : FEATURE_SCHEMA_OHLCV_V1;
        if (!previousArtifact || previousArtifact.algorithm !== 'softmax-regression-v2'
          || previousArtifact.prediction_schema_version !== 'prediction-v2'
          || previousArtifact.model_family !== 'softmax-regression-v2'
          || previousArtifact.feature_schema_version !== expectedFeatureSchema || previousArtifact.prediction_horizon !== 5
          || JSON.stringify(previousArtifact.class_mapping) !== JSON.stringify(['SELL', 'NO_TRADE', 'BUY'])
          || !evaluateModelApproval(previousArtifact).approved) {
          return reply.code(409).send({ error: 'The previous model no longer satisfies the current compatibility and approval policy.' });
        }
        const { error: insertError } = await client.rpc('record_ml_model_deployment_event', {
          p_symbol: symbol, p_timeframe: timeframe, p_model_version: previousVersion, p_action: 'rollback',
          p_reason: reason, p_actor_id: request.authenticatedUserId!,
          p_expected_active_version: currentVersion,
        });
        if (insertError) {
          request.log.error({ code: insertError.code }, 'ML model rollback event could not be recorded');
          const changed = insertError.message?.includes('changed; refresh and retry');
          return reply.code(changed ? 409 : 503).send({ error: changed ? 'The active model changed during rollback. Refresh and try again.' : 'Model rollback could not be recorded.' });
        }
        return { activated: true, symbol, timeframe, version: previousVersion, action: 'rollback', reason };
      } catch {
        return reply.code(503).send({ error: 'Model rollback service is unavailable.' });
      }
    },
  );
  app.get<{ Params: { symbol: string }; Querystring: { timeframe?: string; limit?: string } }>('/api/v1/internal/ml/candles/:symbol', {
    config: { rateLimit: { max: config.marketRateLimitMax, timeWindow: config.rateLimitWindowMs } },
  }, async (request, reply) => {
    const suppliedKey = request.headers['x-ml-service-key'];
    const expectedValue = config.mlServiceApiKey.trim();
    const expected = Buffer.from(expectedValue);
    const supplied = Buffer.from(typeof suppliedKey === 'string' ? suppliedKey : '');
    if (expectedValue.length < 32 || !supplied.length || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return reply.code(expectedValue.length >= 32 ? 401 : 503).send({ error: 'ML service authentication failed.' });
    }
    const symbol = request.params.symbol;
    const timeframe = request.query.timeframe ?? '4h';
    const limit = request.query.limit === undefined ? 1000 : Number(request.query.limit);
    if (!getMarket(symbol) || !/^[A-Z0-9]{2,20}$/.test(symbol) || !isTimeframe(timeframe)
      || !Number.isInteger(limit) || limit < 210 || limit > 1000) {
      return reply.code(400).send({ error: 'A valid supported symbol, timeframe, and limit are required.' });
    }
    if (await isMarketAccessBlocked(symbol)) return reply.code(403).send({ error: 'Market access is disabled by an administrator.' });
    try {
      const series = await fetchMarketData(symbol, timeframe, limit);
      return {
        candles: series.candles,
        dataset: {
          id: series.dataset.id,
          provider: series.dataset.provider,
          quoteCurrency: series.dataset.quoteCurrency,
          sourceInstrument: series.dataset.sourceInstrument,
        },
      };
    } catch (error) {
      if (error instanceof MarketDataProviderError && error.status === 429) {
        if (error.retryAfter) reply.header('Retry-After', error.retryAfter);
        return reply.code(429).send({ error: 'Market data provider rate limit exceeded.' });
      }
      request.log.error({ symbol, timeframe, reason: error instanceof Error ? error.message : 'unknown' }, 'internal ML market-data request failed');
      return reply.code(502).send({ error: 'Market data unavailable.' });
    }
  });

  app.post<{ Body: PredictionRequest }>('/api/v1/ml/predict', {
    preHandler: app.requireAuth,
    config: { rateLimit: { max: config.marketRateLimitMax, timeWindow: config.rateLimitWindowMs } },
  }, async (request: FastifyRequest<{ Body: PredictionRequest }>, reply) => {
    if (!request.accessToken) return reply.code(401).send({ error: 'Authentication required.' });
    const { pair, timeframe } = request.body ?? {};
    if (typeof pair !== 'string' || !/^[A-Z0-9]{2,20}$/.test(pair)
      || typeof timeframe !== 'string' || !validTimeframes.has(timeframe)) {
      return reply.code(400).send({ error: 'A valid pair and timeframe are required.' });
    }
    try {
      return await fetchMLPrediction(pair, timeframe as MLPrediction['timeframe'], request.accessToken);
    } catch (error) {
      if (error instanceof MLPredictionServiceError) return reply.code(error.status).send({ error: error.message });
      request.log.error({ err: error, pair, timeframe }, 'ML prediction request failed');
      return reply.code(502).send({ error: 'ML prediction service is unreachable.' });
    }
  });
}
