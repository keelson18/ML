import type { Timeframe } from '../../../src/lib/types';
import { getCanonicalMarket, getCanonicalMarketUniverse } from '../../../src/lib/markets';
import { providerSupport, supportsTimeframe } from '../../../src/lib/marketCapabilities';
import { config } from '../config';
import { analyze } from '../services/decisionService';
import { getMarketAvailability, recordProviderTimeframeAvailability, recordProviderTimeframeError, recordProviderUnavailable } from '../services/marketAvailability';
import { fetchMarketData, MarketDataProviderError } from '../services/marketDataService';
import { fetchExistingMLPrediction } from '../services/mlPredictionService';
import { persistMarketAnalysis } from '../services/marketIntelligencePersistence';
import { evaluateSignalOutcomes } from '../services/signalOutcomeEvaluator';
import { evaluatePredictionOutcomes } from '../services/predictionOutcomeEvaluator';
import { hasFreshClosedCandleData } from '../trader/market-data-quality';
import { candleSeconds, selectClosedCandles } from '../trader/candle-math';
import { traderConfig } from '../trader/config';
import { nextScheduledRunAt } from './candle-clock';
import { assembleHigherTimeframeCandles, requiredHigherTimeframes, type HigherTimeframeCandles } from './analysis-context';

type MarketAnalysisState = 'disabled' | 'starting' | 'monitoring' | 'degraded' | 'stopped';
export interface MarketIntelligenceSnapshot {
  state: MarketAnalysisState;
  cycleInProgress: boolean;
  registeredMarkets: number;
  verifiedMarkets: number;
  monitoredTimeframes: Timeframe[];
  analysesPersisted: number;
  signalsPublished: number;
  outcomesEvaluated: number;
  signalsCompleted: number;
  predictionsEvaluated: number;
  predictionsMissingData: number;
  lastCycleAt: string | null;
  lastAnalysisAt: string | null;
  lastError: string | null;
}

const MINIMUM_CANDLES = 60;
const CANDLE_LIMIT = 1000;

export class MarketIntelligenceScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active = false;
  private running: Promise<void> | undefined;
  private readonly nextCheckAt = new Map<string, number>();
  private readonly lastCandleAt = new Map<string, number>();
  private snapshot: MarketIntelligenceSnapshot = {
    state: config.marketIntelligenceEnabled ? 'stopped' : 'disabled', cycleInProgress: false,
    registeredMarkets: getCanonicalMarketUniverse().filter((market) => market.isActive).length, verifiedMarkets: 0,
    monitoredTimeframes: config.marketIntelligenceTimeframes, analysesPersisted: 0, signalsPublished: 0,
    outcomesEvaluated: 0, signalsCompleted: 0, predictionsEvaluated: 0, predictionsMissingData: 0,
    lastCycleAt: null, lastAnalysisAt: null, lastError: null,
  };

  getSnapshot(): MarketIntelligenceSnapshot { return { ...this.snapshot, monitoredTimeframes: [...this.snapshot.monitoredTimeframes] }; }

  start(): void {
    if (!config.marketIntelligenceEnabled || this.active) return;
    this.active = true;
    this.snapshot = { ...this.snapshot, state: 'starting' };
    void this.runCycle();
  }

  stop(): void {
    this.active = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.snapshot = { ...this.snapshot, state: config.marketIntelligenceEnabled ? 'stopped' : 'disabled' };
  }

  private scheduleNext(): void {
    if (!this.active) return;
    this.timer = setTimeout(() => { void this.runCycle(); }, config.marketIntelligencePollMs);
  }

  private runCycle(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      this.snapshot = { ...this.snapshot, cycleInProgress: true };
      const cycleStart = Date.now();
      try {
        // Scan every active instrument with a real provider mapping. Readiness is evaluated
        // per symbol/timeframe below; one failing timeframe must not stall the whole universe.
        const providerStatus = getMarketAvailability();
        const markets = getCanonicalMarketUniverse().filter((market) =>
          market.isActive && providerSupport(market).supported);
        const verifiedSymbols = new Set(providerStatus
          .filter((item) => item.timeframes?.some((frame) => frame.status === 'verified'))
          .map((item) => item.symbol));
        this.snapshot = {
          ...this.snapshot,
          registeredMarkets: getCanonicalMarketUniverse().filter((market) => market.isActive).length,
          verifiedMarkets: verifiedSymbols.size,
        };
        const jobs = markets.flatMap((market) => config.marketIntelligenceTimeframes
          .filter((timeframe) => supportsTimeframe(market, timeframe))
          .map((timeframe) => ({ symbol: market.symbol, timeframe })));
        let cursor = 0;
        const worker = async () => {
          while (cursor < jobs.length && this.active) {
            const job = jobs[cursor++];
            if (!job) continue;
            const key = `${job.symbol}:${job.timeframe}`;
            if ((this.nextCheckAt.get(key) ?? 0) > cycleStart) continue;
            try {
              const series = await fetchMarketData(job.symbol, job.timeframe, CANDLE_LIMIT);
              const market = getCanonicalMarket(job.symbol);
              const now = Date.now();
              const closed = selectClosedCandles(series.candles, job.timeframe, now);
              const latest = closed.at(-1);
              const fresh = Boolean(market && !series.stale && latest
                && hasFreshClosedCandleData(series.candles, job.timeframe, now, config.marketDataMaxStaleTtlMultiplier, market));
              const ageMs = latest
                ? Math.max(0, now - (latest.time + candleSeconds(job.timeframe, latest.time)) * 1000)
                : null;
              if (market) {
                recordProviderTimeframeAvailability(
                  job.symbol, job.timeframe, series.candles.length, closed.length,
                  latest ? new Date(latest.time * 1000).toISOString() : null, ageMs, series.stale || Boolean(latest && !fresh),
                );
              }
              if (!fresh || !latest || !market || closed.length < MINIMUM_CANDLES) {
                this.nextCheckAt.set(key, nextScheduledRunAt(Date.now(), job.timeframe, traderConfig.CLOSE_GRACE_MS));
                continue;
              }
              if (latest.time <= (this.lastCandleAt.get(key) ?? 0)) {
                this.nextCheckAt.set(key, nextScheduledRunAt(Date.now(), job.timeframe, traderConfig.CLOSE_GRACE_MS));
                continue;
              }
              const outcomes = await evaluateSignalOutcomes({
                symbol: job.symbol, timeframe: job.timeframe, candle: latest,
                provider: series.dataset.provider, datasetId: series.dataset.id,
              });
              // Prediction learning is deliberately independent of signal publication:
              // BUY, SELL and NO_TRADE model observations all mature on their own horizon.
              const predictionOutcomes = await evaluatePredictionOutcomes({
                symbol: job.symbol, timeframe: job.timeframe, candles: closed,
                provider: series.dataset.provider, datasetId: series.dataset.id,
              }).catch((error) => {
                console.error(JSON.stringify({
                  event: 'ml_prediction_outcome_evaluation_failed',
                  symbol: job.symbol,
                  timeframe: job.timeframe,
                  reason: error instanceof Error ? error.message : 'Unknown prediction outcome error.',
                }));
                return { evaluated: 0, missedData: 0 };
              });
              const higherTimeframes = requiredHigherTimeframes(job.timeframe, config.marketIntelligenceTimeframes);
              const higherSeries = await Promise.all(higherTimeframes.map(async (timeframe) => {
                try {
                  const higher = await fetchMarketData(job.symbol, timeframe, CANDLE_LIMIT);
                  if (higher.stale || !hasFreshClosedCandleData(higher.candles, timeframe, Date.now(), config.marketDataMaxStaleTtlMultiplier, market)) {
                    return [timeframe, []] as const;
                  }
                  return [timeframe, higher.candles] as const;
                } catch {
                  return [timeframe, []] as const;
                }
              }));
              const higherInput = Object.fromEntries(higherSeries) as HigherTimeframeCandles;
              const mlPrediction = await fetchExistingMLPrediction(job.symbol, job.timeframe, closed).catch(() => {
                // ML is supplementary evidence. A model-service outage must not suppress
                // otherwise valid deterministic market analysis or signal lifecycle updates.
                return undefined;
              });
              const result = await analyze({
                symbol: job.symbol, timeframe: job.timeframe, candles: closed,
                candlesByTimeframe: assembleHigherTimeframeCandles(higherInput, job.timeframe, config.marketIntelligenceTimeframes),
                candleClosure: 'verified_closed', dataState: 'ready',
                dataSource: { provider: series.dataset.provider, fetchedAt: series.fetchedAt, datasetId: series.dataset.id, marketType: market.marketType },
                ml: mlPrediction ? {
                  prediction: mlPrediction,
                  featureSnapshot: mlPrediction.feature_snapshot,
                  datasetId: mlPrediction.dataset_id,
                } : undefined,
              });
              const persisted = await persistMarketAnalysis({
                symbol: job.symbol, marketType: market.marketType, timeframe: job.timeframe,
                candleTime: latest.time, provider: series.dataset.provider, datasetId: series.dataset.id,
                referencePrice: latest.close, decision: result.decision.result,
              });
              this.lastCandleAt.set(key, latest.time);
              this.nextCheckAt.set(key, nextScheduledRunAt(Date.now(), job.timeframe, traderConfig.CLOSE_GRACE_MS));
              this.snapshot = {
                ...this.snapshot,
                analysesPersisted: this.snapshot.analysesPersisted + (persisted.duplicate ? 0 : 1),
                signalsPublished: this.snapshot.signalsPublished + (persisted.signalId && !persisted.duplicate ? 1 : 0),
                outcomesEvaluated: this.snapshot.outcomesEvaluated + outcomes.evaluated,
                signalsCompleted: this.snapshot.signalsCompleted + outcomes.terminal,
                predictionsEvaluated: this.snapshot.predictionsEvaluated + predictionOutcomes.evaluated,
                predictionsMissingData: this.snapshot.predictionsMissingData + predictionOutcomes.missedData,
                lastAnalysisAt: new Date().toISOString(),
              };
            } catch (error) {
              const reason = error instanceof Error ? error.message : 'Market intelligence cycle failed.';
              if (error instanceof MarketDataProviderError && error.status === 404) {
                recordProviderUnavailable(job.symbol, job.timeframe);
              } else {
                const category = error instanceof MarketDataProviderError && error.status === 429 ? 'rate-limited'
                  : error instanceof Error && /timeout|timed out/i.test(error.message) ? 'timeout'
                    : 'provider-or-validation-error';
                recordProviderTimeframeError(job.symbol, job.timeframe, category);
              }
              this.snapshot = { ...this.snapshot, state: 'degraded', lastError: `${job.symbol} ${job.timeframe}: ${reason}` };
              const retryDelay = error instanceof MarketDataProviderError && error.status === 429
                ? Math.max(config.marketIntelligencePollMs, 60_000)
                : Math.max(config.marketIntelligencePollMs, 30_000);
              this.nextCheckAt.set(key, Date.now() + retryDelay);
              console.error(JSON.stringify({ event: 'market_intelligence_job_failed', symbol: job.symbol, timeframe: job.timeframe, reason }));
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(config.marketIntelligenceConcurrency, jobs.length) }, worker));
        if (this.snapshot.state !== 'degraded') this.snapshot = { ...this.snapshot, state: 'monitoring', lastError: null };
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Market intelligence cycle failed.';
        this.snapshot = { ...this.snapshot, state: 'degraded', lastError: reason };
        console.error(JSON.stringify({ event: 'market_intelligence_cycle_failed', reason }));
      } finally {
        this.snapshot = { ...this.snapshot, cycleInProgress: false, lastCycleAt: new Date().toISOString() };
        this.running = undefined;
        this.scheduleNext();
      }
    })();
    return this.running;
  }
}

export const marketIntelligenceScheduler = new MarketIntelligenceScheduler();
