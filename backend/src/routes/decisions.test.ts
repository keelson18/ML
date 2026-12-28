import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AutonomousPipeline } from '../autonomy/pipeline';
import { decisionRoutes } from './decisions';
import { fingerprintCandleDataset } from '../../../shared/candle-dataset';

const mocks = vi.hoisted(() => ({
  fetchMarketData: vi.fn(),
  fetchMLPrediction: vi.fn(),
  analyze: vi.fn(),
  appendAiLearningJournalEvent: vi.fn(),
  availabilityStatus: 'verified' as 'verified' | 'unavailable' | 'unverified',
  availabilitySymbols: ['BTCUSD'],
}));

vi.mock('../services/marketDataService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/marketDataService')>()),
  fetchMarketData: mocks.fetchMarketData,
}));
vi.mock('../services/decisionService', () => ({ analyze: mocks.analyze }));
vi.mock('../services/mlPredictionService', () => ({ fetchMLPrediction: mocks.fetchMLPrediction }));
vi.mock('../services/marketAvailability', () => ({
  getMarketAvailability: () => mocks.availabilitySymbols.map((symbol) => ({ symbol, status: mocks.availabilityStatus, checkedAt: 1 })),
}));
// Deterministic tests: never reach Supabase. The research-context lookup and the
// AI Learning journal write are network I/O; leaving them unmocked made this suite
// flaky (5s timeout) when run under parallel load.
vi.mock('../services/aiLearningJournal', () => ({
  appendAiLearningJournalEvent: mocks.appendAiLearningJournalEvent,
}));
vi.mock('../db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db')>()),
  getSupabaseClientWithToken: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            in: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }),
          }),
        }),
      }),
    }),
  }),
}));

let lastClosedTime = 0;

function series() {
  const closed = Array.from({ length: 240 }, (_, index) => ({
    time: lastClosedTime - (239 - index) * 3600,
    open: 100, high: 101, low: 99, close: 100, volume: 1,
  }));
  const forming = { time: lastClosedTime + 10 * 3600, open: 100, high: 101, low: 99, close: 100, volume: 1 };
  return {
    candles: [...closed, forming],
    instrument: { marketType: 'crypto' },
    dataset: { id: 'test-provider:test-series', provider: 'massive' },
    fetchedAt: Date.now(),
    stale: false,
  };
}

async function createApp() {
  const app = Fastify();
  app.decorateRequest('authenticatedUserId', null);
  app.decorateRequest('accessToken', null);
  app.decorate('requireAuth', async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.headers.authorization?.slice('Bearer '.length);
    if (!token) {
      reply.code(401).send({ error: 'Authentication required' });
      return;
    }
    request.authenticatedUserId = token;
    request.accessToken = token;
  });
  app.decorate('requireAdmin', app.requireAuth);
  await app.register(decisionRoutes, new AutonomousPipeline({ symbols: [] }));
  await app.ready();
  return app;
}

function analyzeRequest(app: Awaited<ReturnType<typeof createApp>>, token: string, payload: unknown = { symbol: 'BTCUSD', timeframe: '1h', candles: series().candles, seriesRevision: 1 }) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/decisions/analyze',
    headers: { authorization: `Bearer ${token}` },
    payload: payload as Record<string, unknown>,
  });
}

describe('server-side decision analysis', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.availabilityStatus = 'verified';
    mocks.availabilitySymbols = ['BTCUSD'];
    lastClosedTime = Math.floor(Date.now() / 3_600_000) * 3_600 - 3_600;
    mocks.fetchMarketData.mockImplementation(async () => series());
    mocks.fetchMLPrediction.mockResolvedValue({ pair: 'BTCUSD', timeframe: '1h', schema_version: 'prediction-v2', feature_schema_version: 'ohlcv-indicators-14-v1', prediction: 'BUY', probabilities: { buy: 0.7, sell: 0.1, no_trade: 0.2 }, calibrated: true, calibration_method: 'validation-buckets-v1', higher_timeframe_alignment: 'aligned', abstention_reasons: [], probability: 0.7, expected_move_pct: null,
      model_version: 'route-test-model', training_dataset_id: 'test-training', feature_snapshot: { rsi14: 0.6, return1: 0.01 },
      confidence: 'medium', edge_status: 'approved',
      dataset_id: 'pending-test-fingerprint', data_end: lastClosedTime, data_fetched_at: Date.now(), prediction_timestamp: new Date().toISOString() });
    mocks.analyze.mockImplementation(async () => ({ decision: { result: { decision: 'NO_TRADE' } } }));
    mocks.appendAiLearningJournalEvent.mockResolvedValue('journal-event-id');
  });

  it('rejects malformed chart candles and does not fetch a second provider snapshot', async () => {
    const app = await createApp();
    const response = await analyzeRequest(app, 'user-reject', { symbol: 'BTCUSD', timeframe: '1h', candles: [{ time: 1, open: 1, high: 1, low: 1, close: 1, volume: 0 }], seriesRevision: 1 });
    expect(response.statusCode).toBe(400);
    expect(String(response.json().error)).toContain('between 60 and 1000');
    expect(mocks.fetchMarketData).not.toHaveBeenCalled();
    await app.close();
  });

  it('rejects unknown symbols before fetching', async () => {
    const app = await createApp();
    const response = await analyzeRequest(app, 'user-unknown', { symbol: 'NOTREAL', timeframe: '1h', candles: series().candles, seriesRevision: 1 });
    expect(response.statusCode).toBe(400);
    expect(mocks.fetchMarketData).not.toHaveBeenCalled();
    await app.close();
  });

  it('attaches a lineage-matched ML prediction to the exact authenticated chart decision', async () => {
    const app = await createApp();
    const expectedCandles = series().candles.slice(0, -1);
    const expectedDatasetId = await fingerprintCandleDataset('BTCUSD', '1h', expectedCandles);
    mocks.fetchMLPrediction.mockResolvedValueOnce({ pair: 'BTCUSD', timeframe: '1h', schema_version: 'prediction-v2', feature_schema_version: 'ohlcv-indicators-14-v1', prediction: 'BUY', probabilities: { buy: 0.7, sell: 0.1, no_trade: 0.2 }, calibrated: true, calibration_method: 'validation-buckets-v1', higher_timeframe_alignment: 'aligned', abstention_reasons: [], probability: 0.7, expected_move_pct: null, model_version: 'route-test-model', training_dataset_id: 'test-training', feature_snapshot: { rsi14: 0.6, return1: 0.01 }, confidence: 'medium', edge_status: 'approved', dataset_id: expectedDatasetId, data_end: lastClosedTime, data_fetched_at: Date.now(), prediction_timestamp: new Date().toISOString() });
    const response = await analyzeRequest(app, 'user-ml-features');
    expect(response.statusCode).toBe(200);
    expect(mocks.fetchMLPrediction).toHaveBeenCalledWith('BTCUSD', '1h', 'user-ml-features', expect.arrayContaining([expect.objectContaining({ time: lastClosedTime })]));
    expect(mocks.fetchMarketData).not.toHaveBeenCalled();
    const input = mocks.analyze.mock.calls[0]?.[0];
    expect(input.candles.at(-1).time).toBe(lastClosedTime);
    expect(input.dataSource.datasetId).toBe(expectedDatasetId);
    expect(response.json().seriesRevision).toBe(1);
    expect(input.ml.prediction).toMatchObject({ model_version: 'route-test-model', prediction: 'BUY' });
    expect(input.ml.datasetId).toBe(expectedDatasetId);
    expect(input.ml.featureSnapshot).toMatchObject({ rsi14: 0.6, return1: 0.01 });
    await app.close();
  });

  it('continues deterministic analysis when the ML prediction service is unavailable', async () => {
    mocks.fetchMLPrediction.mockRejectedValueOnce(new Error('ML model is not trained.'));
    const app = await createApp();
    const response = await analyzeRequest(app, 'user-ml-unavailable');
    expect(response.statusCode).toBe(200);
    expect(mocks.analyze.mock.calls[0]?.[0].ml).toBeUndefined();
    await app.close();
  });

  it('rejects markets whose registry provider has no adapter', async () => {
    const app = await createApp();
    const response = await analyzeRequest(app, 'user-unconfigured', { symbol: 'JP225', timeframe: '1h', candles: series().candles, seriesRevision: 1 });
    expect(response.statusCode).toBe(400);
    expect(String(response.json().error)).toContain('not supported by a configured provider adapter');
    expect(mocks.fetchMarketData).not.toHaveBeenCalled();
    await app.close();
  });

  // it('accepts every asset class that has a real provider adapter', async () => {
  //   mocks.availabilitySymbols = ['AAPL', 'EURUSD', 'SPX500', 'XAUUSD'];
  //   const app = await createApp();
  //   for (const [symbol, userId] of [['AAPL', 'user-stock'], ['EURUSD', 'user-forex'], ['SPX500', 'user-index'], ['XAUUSD', 'user-commodity']] as const) {
  //     const response = await analyzeRequest(app, userId, { symbol, timeframe: '1h' });
  //     expect({ symbol, status: response.statusCode }).toEqual({ symbol, status: 200 });
  //   }
  //   await app.close();
  // });

  // it('analyzes an unverified market only after fetching fresh validated candles', async () => {
  //   mocks.availabilityStatus = 'unverified';
  //   const app = await createApp();
  //   const response = await analyzeRequest(app, 'user-unverified');
  //   expect(response.statusCode).toBe(200);
  //   expect(mocks.fetchMarketData).toHaveBeenCalledWith('BTCUSD', '1h', 1000);
  //   expect(mocks.analyze).toHaveBeenCalledTimes(1);
  //   await app.close();
  // });

  it('blocks a market known to be unavailable from its configured provider', async () => {
    mocks.availabilityStatus = 'unavailable';
    const app = await createApp();
    const response = await analyzeRequest(app, 'user-unavailable');
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: 'Market is unavailable from the configured provider.' });
    expect(mocks.fetchMarketData).not.toHaveBeenCalled();
    expect(mocks.analyze).not.toHaveBeenCalled();
    await app.close();
  });

  it('rejects non-monotonic or invalid OHLC values', async () => {
    const app = await createApp();
    const candles = series().candles;
    candles[10] = { ...candles[10]!, high: candles[10]!.low - 1 };
    const response = await analyzeRequest(app, 'user-malformed', { symbol: 'BTCUSD', timeframe: '1h', candles, seriesRevision: 1 });
    expect(response.statusCode).toBe(400);
    expect(mocks.analyze).not.toHaveBeenCalled();
    await app.close();
  });

  it('rejects oversized chart candle snapshots', async () => {
    const app = await createApp();
    const response = await analyzeRequest(app, 'user-too-many', { symbol: 'BTCUSD', timeframe: '1h', candles: Array.from({ length: 1001 }, (_, i) => ({ time: i + 1, open: 1, high: 1, low: 1, close: 1, volume: 0 })), seriesRevision: 1 });
    expect(response.statusCode).toBe(400);
    expect(mocks.analyze).not.toHaveBeenCalled();
    await app.close();
  });

  it('waits when the chart snapshot contains only forming candles', async () => {
    const app = await createApp();
    const candles = Array.from({ length: 60 }, (_, i) => ({ time: Math.floor(Date.now() / 3_600_000) * 3600 + i * 3600, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
    const response = await analyzeRequest(app, 'user-forming-only', { symbol: 'BTCUSD', timeframe: '1h', candles, seriesRevision: 1 });
    expect(response.statusCode).toBe(503);
    expect(mocks.analyze).not.toHaveBeenCalled();
    await app.close();
  });

  it('uses the newly closed chart candle immediately after the shared timeframe boundary', async () => {
    const boundary = Math.floor(Date.now() / 3_600_000) * 3_600;
    lastClosedTime = boundary - 3_600;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(boundary * 1000 + 1_000);
    const app = await createApp();
    try {
      const response = await analyzeRequest(app, 'user-close-boundary');
      expect(response.statusCode).toBe(200);
      expect(mocks.analyze.mock.calls[0]?.[0].candles.at(-1).time).toBe(boundary - 3_600);
    } finally {
      clock.mockRestore();
      await app.close();
    }
  });

  it('deduplicates analysis by completed candle even when the chart revision advances', async () => {
    const app = await createApp();
    const first = await analyzeRequest(app, 'user-idempotent');
    const second = await analyzeRequest(app, 'user-idempotent', { symbol: 'BTCUSD', timeframe: '1h', candles: series().candles, seriesRevision: 2 });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json().cached).toBe(true);
    expect(second.json().seriesRevision).toBe(1);
    expect(mocks.analyze).toHaveBeenCalledTimes(1);
    await app.close();
  });

  // it('serves repeats for the same closed bar from cache without re-analysing', async () => {
  //   const app = await createApp();
  //   const first = await analyzeRequest(app, 'user-cache');
  //   const second = await analyzeRequest(app, 'user-cache');
  //   expect(first.json()).toMatchObject({ cached: false });
  //   expect(second.json()).toMatchObject({ cached: true });
  //   expect(mocks.analyze).toHaveBeenCalledTimes(1);
  //   await app.close();
  // });

  // it('passes only boundary-verified closed candles with provider provenance to analysis', async () => {
  //   const app = await createApp();
  //   await analyzeRequest(app, 'user-closed-check');
  //   const [, userId] = mocks.analyze.mock.calls[0] ?? [];
  //   const [input] = mocks.analyze.mock.calls[0] ?? [];
  //   expect(userId).toBe('user-closed-check');
  //   expect(input).toMatchObject({
  //     candleClosure: 'verified_closed', dataState: 'ready',
  //     dataSource: { provider: 'massive', marketType: 'crypto', datasetId: 'test-provider:test-series' },
  //   });
  //   expect(input.candles.at(-1).time).toBe(lastClosedTime);
  //   await app.close();
  // });

//   it('charges the quota only for uncached analyses', async () => {
//     const max = config.analyzeRateLimitMax;
//     const originalWindowMs = config.rateLimitWindowMs;
//     config.rateLimitWindowMs = 24 * 60 * 60 * 1000;
//     const app = await createApp();
//     const clock = vi.spyOn(Date, 'now');
//     const realNow = Date.now();
//     let elapsedMs = 0;
//     clock.mockImplementation(() => realNow + elapsedMs);
//     try {
//       for (let index = 0; index < max + 5; index += 1) {
//         expect((await analyzeRequest(app, 'user-quota')).statusCode).toBe(200);
//       }
//       for (let index = 1; index < max; index += 1) {
//         lastClosedTime += 3600;
//         elapsedMs += 3_600_000;
//         expect((await analyzeRequest(app, 'user-quota')).statusCode).toBe(200);
//       }
//       lastClosedTime += 3600;
//       elapsedMs += 3_600_000;
//       const limited = await analyzeRequest(app, 'user-quota');
//       expect(limited.statusCode).toBe(429);
//       expect(limited.json()).toEqual({ error: 'Analysis is busy. Try again shortly.' });
//       expect(mocks.analyze).toHaveBeenCalledTimes(max);
//     } finally {
//       config.rateLimitWindowMs = originalWindowMs;
//       clock.mockRestore();
//       await app.close();
//     }
//   });

//   it('keeps cache entries separate per user', async () => {
//     const app = await createApp();
//     await analyzeRequest(app, 'user-a');
//     const other = await analyzeRequest(app, 'user-b');
//     expect(other.json()).toMatchObject({ cached: false });
//     expect(mocks.analyze).toHaveBeenCalledTimes(2);
//     await app.close();
//   });
 });
