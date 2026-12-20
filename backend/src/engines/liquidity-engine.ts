import {
  detectFVGs,
  detectLiquiditySweeps,
  detectLiquidityZones,
  detectOrderBlocks,
  calculatePremiumDiscountZones,
  type FVG,
  type LiquidityZone,
  type OrderBlock,
  SMC_CONFIG,
} from '../../../src/lib/smc';
import { atr } from '../../../src/lib/indicators';
import { getMarket } from '../../../src/lib/markets';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';
import { candleSeconds } from '../trader/candle-math';
import { analyzeMarketStructure } from '../../../src/lib/market-structure';
import { setupFromBreakoutRetest, setupFromContinuationPoi, setupFromLiquiditySweep, setupFromRangeReversal, type SetupState } from '../trader/setup-state-machine';

export interface HigherTimeframePoi {
  id: string;
  configVersion: string;
  timeframe: '1h' | '4h' | '1d';
  kind: 'order_block' | 'fair_value_gap' | 'liquidity';
  direction: 'bullish' | 'bearish' | 'neutral';
  startTime: number;
  low: number;
  high: number;
  status: string;
  relationToPrice: 'containing_price' | 'near_price' | 'distant';
}

export interface LiquidityAnalysis {
  zones: LiquidityZone[];
  sweeps: LiquidityZone[];
  orderBlocks: OrderBlock[];
  fairValueGaps: FVG[];
  dealingRange: ReturnType<typeof calculatePremiumDiscountZones>;
  higherTimeframePois: { status: 'available'; items: HigherTimeframePoi[] } | { status: 'unavailable'; reason: string };
  setupCandidates: SetupState[];
  observedCount: number;
  inferredCount: number;
}

const ENGINE_NAME = 'liquidity-intelligence';
const ENGINE_VERSION = '1.0.0';

function evidenceFor(result: LiquidityAnalysis): EngineEvidence[] {
  const zoneEvidence: EngineEvidence[] = result.zones.slice(-10).map((zone) => ({
    id: `${ENGINE_NAME}:zone:${zone.id}`,
    kind: 'calculated',
    source: ENGINE_NAME,
    direction: 'neutral',
    score: zone.quality.score,
    explanation: `${zone.type} liquidity near ${zone.price.toPrecision(7)}; ${zone.quality.explanation} Lifecycle: ${zone.status}.`,
  }));
  const sweepEvidence: EngineEvidence[] = result.sweeps.map((sweep) => ({
    id: `${ENGINE_NAME}:sweep:${sweep.id}`,
    kind: 'inferred',
    source: ENGINE_NAME,
    direction: 'neutral',
    score: sweep.strength,
    explanation: `Liquidity was ${sweep.status} at ${sweep.price.toPrecision(7)}; penetration ${sweep.sweep?.penetrationAtr.toFixed(2) ?? 'n/a'} ATR${sweep.sweep?.followThrough ? ' with follow-through' : ''}.`,
  }));
  const rangeEvidence: EngineEvidence[] = result.dealingRange ? [{
    id: `${ENGINE_NAME}:dealing-range:${result.dealingRange.id}`,
    kind: 'calculated', source: ENGINE_NAME, direction: 'neutral',
    explanation: `Price is in ${result.dealingRange.type} of the ${result.dealingRange.direction} dealing range ${result.dealingRange.low.toPrecision(7)}–${result.dealingRange.high.toPrecision(7)}; equilibrium ${result.dealingRange.mid.toPrecision(7)}.`,
  }] : [];
  const higherTimeframePoiEvidence: EngineEvidence[] = result.higherTimeframePois.status === 'available'
    ? result.higherTimeframePois.items.filter((item) => item.relationToPrice !== 'distant').slice(0, 12).map((item) => ({
      id: `${ENGINE_NAME}:htf-poi:${item.id}`, kind: 'calculated', source: ENGINE_NAME,
      direction: item.direction,
      explanation: `${item.timeframe} ${item.kind.replaceAll('_', ' ')} ${item.status} at ${item.low.toPrecision(7)}–${item.high.toPrecision(7)} is ${item.relationToPrice.replaceAll('_', ' ')}.`,
    })) : [];
  const setupEvidence: EngineEvidence[] = result.setupCandidates.map((setup) => ({
    id: `${ENGINE_NAME}:setup:${setup.id}`, kind: 'inferred', source: ENGINE_NAME,
    direction: setup.direction, explanation: `${setup.type} setup is ${setup.lifecycle}; ${setup.reason} Accepted events: ${setup.evidenceIds.length}.`,
  }));
  return [...zoneEvidence, ...sweepEvidence, ...rangeEvidence, ...higherTimeframePoiEvidence, ...setupEvidence];
}

export const liquidityIntelligenceEngine: IntelligenceEngine<LiquidityAnalysis> & {
  analyze(context: EngineContext): EngineResult<LiquidityAnalysis>;
} = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,

  analyze(context: EngineContext): EngineResult<LiquidityAnalysis> {
    const startedAt = performance.now();
    const market = getMarket(context.symbol);
    const smcContext = { symbol: context.symbol, timeframe: context.timeframe, marketType: market?.marketType, tickSize: market?.tickSize,
      datasetId: context.dataSource?.datasetId, dataQualityStatus: context.dataState };
    const zones = detectLiquidityZones(context.candles, 30, smcContext);
    const sweeps = detectLiquiditySweeps(context.candles, smcContext);
    const orderBlocks = detectOrderBlocks(context.candles, smcContext);
    const fairValueGaps = detectFVGs(context.candles, smcContext);
    const dealingRange = calculatePremiumDiscountZones(context.candles, smcContext);
    const primary = context.candles.at(-1);
    const asOf = primary ? (primary.closeTime ?? (primary.time + candleSeconds(context.timeframe, primary.time)) * 1000) : Number.NEGATIVE_INFINITY;
    const primaryAtr = atr(context.candles, 14).at(-1);
    const proximity = Number.isFinite(primaryAtr) && primaryAtr! > 0 ? primaryAtr! : Math.abs(primary?.close ?? 0) * 0.005;
    const higherTimeframePois = context.candlesByTimeframe
      ? (['1d', '4h', '1h'] as const).flatMap((timeframe) => {
        const supplied = context.candlesByTimeframe?.[timeframe];
        if (!supplied) return [];
        const completed = supplied.filter((candle) => (candle.closeTime ?? (candle.time + candleSeconds(timeframe, candle.time)) * 1000) <= asOf);
        if (completed.length < 20) return [];
        const timeframeContext = { ...smcContext, timeframe };
        const objects: Array<Omit<HigherTimeframePoi, 'relationToPrice'>> = [
          ...detectOrderBlocks(completed, timeframeContext).filter((item) => item.lifecycle === 'active' || item.lifecycle === 'partially_mitigated')
            .map((item) => ({ id: item.id, configVersion: item.configVersion, timeframe, kind: 'order_block' as const, direction: item.type, startTime: item.createdAt, low: item.low, high: item.high, status: item.lifecycle })),
          ...detectFVGs(completed, timeframeContext).filter((item) => item.lifecycle === 'active' || item.lifecycle === 'partially_mitigated')
            .map((item) => ({ id: item.id, configVersion: item.configVersion, timeframe, kind: 'fair_value_gap' as const, direction: item.type, startTime: item.createdAt, low: item.bottom, high: item.top, status: item.lifecycle })),
          ...detectLiquidityZones(completed, 30, timeframeContext).filter((item) => item.status === 'confirmed')
            .map((item) => ({ id: item.id, configVersion: SMC_CONFIG.version, timeframe, kind: 'liquidity' as const, direction: 'neutral' as const, startTime: item.createdAt, low: item.low, high: item.high, status: item.status })),
        ];
        return objects.map((item) => ({ ...item, relationToPrice: (primary && primary.close >= item.low && primary.close <= item.high ? 'containing_price'
          : primary && Math.min(Math.abs(primary.close - item.low), Math.abs(primary.close - item.high)) <= proximity ? 'near_price' : 'distant') as HigherTimeframePoi['relationToPrice'] }));
      })
      : [];
    const timeframeSeconds = candleSeconds(context.timeframe, primary?.time ?? 0);
    const datasetId = context.dataSource?.datasetId ?? context.inputContextId;
    const canEmitSetups = context.candleClosure === 'verified_closed' && context.dataState !== 'stale' && context.dataState !== 'failed';
    const setupCandidates: SetupState[] = canEmitSetups ? sweeps.flatMap((zone) => {
      const state = setupFromLiquiditySweep({ symbol: context.symbol, datasetId, timeframeSeconds, zone });
      return state ? [state] : [];
    }) : [];
    if (canEmitSetups && primary && context.trendSnapshot && (context.trendSnapshot.direction === 'up' || context.trendSnapshot.direction === 'down')) {
      const trendTime = context.trendSnapshot.lastConfirmedStructureEvent?.confirmationTime ?? context.trendSnapshot.candleTime;
      if (trendTime !== null) {
        for (const poi of higherTimeframePois.filter((item) => item.kind !== 'liquidity' && item.direction !== 'neutral')) {
          const continuation = setupFromContinuationPoi({ symbol: context.symbol, datasetId, timeframeSeconds,
            trendDirection: context.trendSnapshot.direction, trendTime, candle: primary,
            poi: { id: poi.id, low: poi.low, high: poi.high, direction: poi.direction as 'bullish' | 'bearish', status: poi.status }, atr: proximity });
          if (continuation) setupCandidates.push(continuation);
        }
      }
    }
    const structure = analyzeMarketStructure(context.candles, 50, context.timeframe);
    const breakout = structure.events.filter((event) => event.type === 'BOS' && event.lifecycle === 'confirmed_break').at(-1);
    const breakoutDirection = breakout?.description.toLowerCase().includes('above') ? 'bullish'
      : breakout?.description.toLowerCase().includes('below') ? 'bearish' : undefined;
    if (canEmitSetups && breakout && breakoutDirection) {
      const state = setupFromBreakoutRetest({ symbol: context.symbol, datasetId, timeframeSeconds, direction: breakoutDirection,
        event: breakout, candles: context.candles, tolerance: proximity * 0.15 });
      if (state) setupCandidates.push(state);
    }
    if (canEmitSetups && primary) {
      const rangeSetup = setupFromRangeReversal({ symbol: context.symbol, datasetId, timeframeSeconds, range: dealingRange,
        candle: primary, opposingPools: zones, atr: proximity });
      if (rangeSetup) setupCandidates.push(rangeSetup);
    }
    const result: LiquidityAnalysis = {
      zones,
      sweeps,
      orderBlocks,
      fairValueGaps,
      dealingRange,
      setupCandidates,
      higherTimeframePois: higherTimeframePois.length
        ? { status: 'available', items: higherTimeframePois }
        : { status: 'unavailable', reason: 'No completed higher-timeframe series with enough history was supplied for POI analysis.' },
      observedCount: zones.length + orderBlocks.length + fairValueGaps.length,
      inferredCount: sweeps.length,
    };
    const warnings = context.candles.length < 10
      ? ['At least 10 candles are recommended for liquidity analysis.']
      : [];

    return {
      engineName: ENGINE_NAME,
      engineVersion: ENGINE_VERSION,
      timestamp: new Date().toISOString(),
      inputContextId: context.inputContextId,
      status: context.candles.length < 10 ? 'degraded' : 'ok',
      result,
      confidence: result.observedCount > 0 ? 0.7 : 0.2,
      evidence: evidenceFor(result),
      warnings,
      latencyMs: performance.now() - startedAt,
    };
  },
};
