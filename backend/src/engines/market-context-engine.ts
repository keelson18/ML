import { adx } from '../../../src/lib/indicators/adx';
import { atr, efficiencyRatio, macd, rsi, sma } from '../../../src/lib/indicators';
import type { TrendSnapshot, TrendDirection, TrendStrength, MarketBehaviour, VolatilityLevel } from '../../../src/lib/trend';
import { TREND_ENSEMBLE_CONFIG } from '../../../src/lib/trend';
import { analyzeMarketStructure, MARKET_STRUCTURE_CONFIG, type StructureState } from '../../../src/lib/market-structure';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';
import { candleSeconds } from '../trader/candle-math';

export interface MarketContextAnalysis {
  chartRead: { bias: 'bullish' | 'bearish' | 'neutral'; location: 'at_support' | 'at_resistance' | 'mid-range' | 'breaking_out'; suggestedSetup: 'pullback-continuation' | 'breakout' | 'mean-reversion' | null; summary: string };
  trendState: StructureState;
  volatilityState: VolatilityLevel;
  momentumState: 'bullish' | 'bearish' | 'neutral' | 'unknown';
  sessionContext: 'asia' | 'europe' | 'us' | 'off-hours' | 'unknown';
  regimeCandidates: string[];
  latestPrice?: number;
  atr?: number;
  atrPct?: number;
  rsi?: number;
  contextVersion: string;
  trend: TrendSnapshot;
}

const ENGINE_NAME = 'market-context';
const ENGINE_VERSION = '2.0.0';
const clamp = (value: number, min = -1, max = 1) => Math.max(min, Math.min(max, value));
const finite = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);

function median(values: number[]): number | undefined {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return undefined;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function makeTrend(context: EngineContext, asOf: string): { snapshot: TrendSnapshot; structure: ReturnType<typeof analyzeMarketStructure>; atrValue?: number; rsiValue?: number } {
  const candles = context.candles;
  const closes = candles.map((candle) => candle.close);
  const latestIndex = candles.length - 1;
  const structure = analyzeMarketStructure(candles, MARKET_STRUCTURE_CONFIG.lookback, context.timeframe);
  const atrValues = atr(candles, TREND_ENSEMBLE_CONFIG.periods.atr);
  const rsiValues = rsi(closes, 14);
  const macdValues = macd(closes);
  const movement = adx(candles, TREND_ENSEMBLE_CONFIG.periods.adx);
  const efficiencyValues = efficiencyRatio(closes, TREND_ENSEMBLE_CONFIG.periods.efficiency);
  const sma20 = sma(closes, TREND_ENSEMBLE_CONFIG.periods.fastMa);
  const sma50 = sma(closes, TREND_ENSEMBLE_CONFIG.periods.mediumMa);
  const sma200 = sma(closes, TREND_ENSEMBLE_CONFIG.periods.slowMa);
  const currentAtr = atrValues[latestIndex];
  const currentRsi = rsiValues[latestIndex];
  const currentAdx = movement.adx[latestIndex];
  const plusDI = movement.plusDI[latestIndex];
  const minusDI = movement.minusDI[latestIndex];
  const diSpread = finite(plusDI) && finite(minusDI) ? plusDI - minusDI : undefined;
  const adxSlope = finite(currentAdx) && finite(movement.adx[latestIndex - 3]) ? currentAdx - movement.adx[latestIndex - 3]! : undefined;
  const latestSma20 = sma20[latestIndex];
  const latestSma50 = sma50[latestIndex];
  const latestSma200 = sma200[latestIndex];
  const priorSma20 = sma20[latestIndex - TREND_ENSEMBLE_CONFIG.periods.slopeBars];
  const normalizedMaSlope = finite(latestSma20) && finite(priorSma20) && finite(currentAtr) && currentAtr > 0
    ? (latestSma20 - priorSma20) / currentAtr : undefined;
  const histogram = macdValues.hist[latestIndex];
  const er = efficiencyValues[latestIndex];

  const atrBaseline = median(atrValues.slice(-101, -1));
  const atrToBaseline = finite(currentAtr) && atrBaseline !== undefined && atrBaseline > 0 ? currentAtr / atrBaseline : undefined;
  const volatility: VolatilityLevel = atrToBaseline === undefined ? 'unknown'
    : atrToBaseline >= TREND_ENSEMBLE_CONFIG.thresholds.atrExtremeRatio ? 'extreme'
      : atrToBaseline >= TREND_ENSEMBLE_CONFIG.thresholds.atrHighRatio ? 'high'
        : atrToBaseline <= TREND_ENSEMBLE_CONFIG.thresholds.atrLowRatio ? 'low' : 'normal';

  const structureScore = structure.status !== 'ready' ? null
    : structure.state === 'bullish' ? structure.trendStrength
      : structure.state === 'bearish' ? -structure.trendStrength : null;
  const movementScore = finite(diSpread) ? clamp(diSpread / 30) : null;
  let maScore: number | null = null;
  if (finite(latestSma20) && finite(latestSma50)) {
    const ordering: number[] = [latestSma20 > latestSma50 ? 1 : latestSma20 < latestSma50 ? -1 : 0];
    if (finite(latestSma200)) ordering.push(latestSma50 > latestSma200 ? 1 : latestSma50 < latestSma200 ? -1 : 0);
    const orderScore = ordering.reduce((sum, value) => sum + value, 0) / ordering.length;
    const slopeScore = finite(normalizedMaSlope) ? Math.tanh(normalizedMaSlope / 2) : 0;
    maScore = clamp(orderScore * 0.65 + slopeScore * 0.35);
  }
  const rsiScore = finite(currentRsi) ? clamp((currentRsi - 50) / 25) : undefined;
  const histogramScore = finite(histogram) && finite(currentAtr) && currentAtr > 0 ? Math.tanh((histogram / currentAtr) * 8) : undefined;
  const momentumScore = rsiScore !== undefined && histogramScore !== undefined ? clamp(rsiScore * 0.55 + histogramScore * 0.45) : rsiScore ?? histogramScore ?? null;
  const persistenceScore = finite(er) && latestIndex >= TREND_ENSEMBLE_CONFIG.periods.efficiency
    ? clamp(Math.sign(closes[latestIndex]! - closes[latestIndex - TREND_ENSEMBLE_CONFIG.periods.efficiency]!) * er) : null;
  const hasSufficientCandles = candles.length >= TREND_ENSEMBLE_CONFIG.minimumCandles;
  const hasValidData = structure.status !== 'invalid' && context.dataState !== 'failed';
  const dataQualityScore = hasSufficientCandles && hasValidData && context.dataState !== 'stale' ? 1 : 0.25;

  const components = {
    structure: { score: structureScore, weight: TREND_ENSEMBLE_CONFIG.weights.structure, explanation: structureScore === null ? 'Confirmed swing progression is unavailable or inconclusive.' : `Recent confirmed swing structure scores ${structureScore.toFixed(2)}.` },
    directionalMovement: { score: movementScore, weight: TREND_ENSEMBLE_CONFIG.weights.directionalMovement, explanation: movementScore === null ? 'Directional movement has not warmed up.' : `+DI ${finite(plusDI) ? plusDI.toFixed(1) : 'n/a'} versus -DI ${finite(minusDI) ? minusDI.toFixed(1) : 'n/a'}; ADX measures strength, not direction.` },
    movingAverage: { score: maScore, weight: TREND_ENSEMBLE_CONFIG.weights.movingAverage, explanation: maScore === null ? 'Not enough history for fast/medium moving-average comparison.' : `Average ordering and ATR-normalized fast-average slope score ${maScore.toFixed(2)}.` },
    momentum: { score: momentumScore, weight: TREND_ENSEMBLE_CONFIG.weights.momentum, explanation: momentumScore === null ? 'RSI and MACD momentum are not warmed up.' : 'RSI and MACD histogram jointly confirm or conflict with direction; neither independently defines trend.' },
    persistence: { score: persistenceScore, weight: TREND_ENSEMBLE_CONFIG.weights.persistence, explanation: persistenceScore === null ? 'Directional efficiency is not available.' : `Kaufman efficiency ratio is ${er!.toFixed(2)} with ${persistenceScore >= 0 ? 'upward' : 'downward'} net displacement.` },
    dataQuality: { score: dataQualityScore, weight: 1, explanation: hasSufficientCandles ? 'Candle count meets the minimum structural sample.' : `Trend requires at least ${TREND_ENSEMBLE_CONFIG.minimumCandles} candles; received ${candles.length}.` },
  };

  const weighted = (Object.entries(components) as [keyof typeof components, typeof components.structure][])
    .filter(([key, component]) => key !== 'dataQuality' && component.score !== null)
    .reduce((acc, [, component]) => ({ score: acc.score + component.score! * component.weight, weight: acc.weight + component.weight }), { score: 0, weight: 0 });
  const directionScore = hasSufficientCandles && hasValidData && context.dataState !== 'stale' && weighted.weight > 0 ? weighted.score / weighted.weight : null;
  const contributors = Object.values(components).filter((component) => component.weight < 1 && component.score !== null);
  const direction: TrendDirection = directionScore === null ? 'unknown'
    : directionScore >= TREND_ENSEMBLE_CONFIG.thresholds.directional ? 'up'
      : directionScore <= -TREND_ENSEMBLE_CONFIG.thresholds.directional ? 'down'
        : 'neutral';
  const sign = direction === 'up' ? 1 : direction === 'down' ? -1 : 0;
  const corroborating = contributors.filter((component) => component.score !== null && Math.sign(component.score) === sign && Math.abs(component.score) >= 0.15).length;
  const adxConfirms = finite(currentAdx) && currentAdx >= TREND_ENSEMBLE_CONFIG.thresholds.adxTrending;
  const structuralConfirms = structureScore !== null && Math.sign(structureScore) === sign;
  const strength: TrendStrength = direction === 'unknown' ? 'unknown' : direction === 'neutral' ? 'none'
    : adxConfirms && currentAdx! >= TREND_ENSEMBLE_CONFIG.thresholds.adxStrong && corroborating >= 3 && structuralConfirms && Math.abs(directionScore!) >= TREND_ENSEMBLE_CONFIG.thresholds.strongDirection ? 'strong'
      : adxConfirms && corroborating >= 2 ? 'moderate' : 'weak';

  const rangeConditions = structure.state === 'ranging' && finite(er) && er <= TREND_ENSEMBLE_CONFIG.thresholds.erRange
    && finite(normalizedMaSlope) && Math.abs(normalizedMaSlope) <= 0.5;
  const regime: MarketBehaviour = !hasSufficientCandles || direction === 'unknown' ? 'uncertain'
    : structure.lastBreakout?.lifecycle === 'confirmed_break' ? 'breakout'
      : volatility === 'extreme' && direction === 'neutral' ? 'volatile'
        : rangeConditions && (direction === 'neutral' || strength === 'weak') && volatility === 'low' ? 'compression'
          : rangeConditions && (direction === 'neutral' || strength === 'weak') ? 'ranging'
            : direction !== 'neutral' && corroborating >= 2 ? 'trending' : 'transition';
  const phase = regime === 'breakout' ? 'early'
    : regime === 'transition' ? 'transitioning'
      : regime === 'trending' && strength === 'strong' && finite(adxSlope) && adxSlope < 0 ? 'mature'
        : regime === 'trending' ? 'developing' : 'unknown';
  const confidence = directionScore === null ? 0 : Math.min(1, Math.abs(directionScore) * (contributors.length / 5) * dataQualityScore);
  const reasons = [
    ...structure.reasons,
    `Direction ${direction} and strength ${strength} are scored from ${contributors.length} available evidence families.`,
    `Behavior is ${regime}; volatility is independently ${volatility}.`,
    ...(finite(currentAdx) ? [`ADX ${currentAdx.toFixed(2)} is a strength measure; DI spread is ${finite(diSpread) ? diSpread.toFixed(2) : 'unavailable'}.`] : ['ADX/DI are not warmed up.']),
  ];
  const lastEvent = structure.events.filter((event) => event.confirmationTime <= (candles.at(-1)?.time ?? -Infinity)).at(-1);
  const snapshot: TrendSnapshot = {
    schemaVersion: '1.0.0', configVersion: TREND_ENSEMBLE_CONFIG.version,
    symbol: context.symbol, marketType: context.dataSource?.marketType, timeframe: context.timeframe, inputContextId: context.inputContextId,
    ...(context.dataSource ? { dataSource: { provider: context.dataSource.provider, datasetId: context.dataSource.datasetId, fetchedAt: context.dataSource.fetchedAt } } : {}),
    dataState: context.dataState ?? 'degraded', candleClosure: context.candleClosure ?? 'unknown',
    direction, strength, regime, volatility, phase, directionScore, confidence,
    confidenceSemantics: 'evidence_score_not_calibrated_probability', components,
    indicators: {
      ...(finite(currentAdx) ? { adx: currentAdx } : {}), ...(finite(adxSlope) ? { adxSlope } : {}),
      ...(finite(plusDI) ? { plusDI } : {}), ...(finite(minusDI) ? { minusDI } : {}), ...(finite(diSpread) ? { diSpread } : {}),
      ...(finite(currentRsi) ? { rsi: currentRsi } : {}), ...(finite(er) ? { efficiencyRatio: er } : {}),
      ...(finite(currentAtr) ? { atr: currentAtr } : {}), ...(finite(atrToBaseline) ? { atrToBaseline } : {}),
      ...(finite(latestSma20) ? { sma20: latestSma20 } : {}), ...(finite(latestSma50) ? { sma50: latestSma50 } : {}),
      ...(finite(latestSma200) ? { sma200: latestSma200 } : {}), ...(finite(normalizedMaSlope) ? { normalizedMaSlope } : {}),
    },
    ...(lastEvent ? { lastConfirmedStructureEvent: { type: lastEvent.type, pivotTime: lastEvent.pivotTime, confirmationTime: lastEvent.confirmationTime, level: lastEvent.level, invalidation: lastEvent.invalidation } } : {}),
    candleTime: candles.at(-1)?.time ?? null, asOf,
    reasons,
    higherTimeframe: { status: 'unavailable', reason: 'No higher-timeframe completed candle series is supplied to this analysis.' },
  };
  return { snapshot, structure, ...(finite(currentAtr) ? { atrValue: currentAtr } : {}), ...(finite(currentRsi) ? { rsiValue: currentRsi } : {}) };
}

function evidenceFor(trend: TrendSnapshot): EngineEvidence[] {
  return (Object.entries(trend.components) as [string, TrendSnapshot['components']['structure']][]).map(([family, component]) => ({
    id: `${ENGINE_NAME}:${family}`, kind: 'calculated', source: ENGINE_NAME, correlationGroup: family === 'momentum' || family === 'movingAverage' ? 'price-derived-trend' : family,
    direction: component.score === null ? 'neutral' : component.score > 0 ? 'bullish' : component.score < 0 ? 'bearish' : 'neutral',
    ...(component.score === null ? {} : { score: Math.abs(component.score) }), explanation: component.explanation,
  }));
}

export const marketContextEngine: IntelligenceEngine<MarketContextAnalysis> = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,
  analyze(context: EngineContext): EngineResult<MarketContextAnalysis> {
    const startedAt = performance.now();
    const asOf = new Date().toISOString();
    const { snapshot, structure, atrValue, rsiValue } = makeTrend(context, asOf);
    const htfSeries = context.candlesByTimeframe;
    const primary = context.candles.at(-1);
    const primaryCloseTime = primary ? (primary.closeTime ?? (primary.time + candleSeconds(context.timeframe, primary.time)) * 1000) : Number.POSITIVE_INFINITY;
    const multiTimeframe = (['1d', '4h', '1h'] as const).flatMap<NonNullable<TrendSnapshot['multiTimeframe']>[number]>((timeframe) => {
      const supplied = htfSeries?.[timeframe];
      if (!supplied) return [];
      const series = supplied.filter((candle) => {
        const closeTime = candle.closeTime ?? (candle.time + candleSeconds(timeframe, candle.time)) * 1000;
        return closeTime <= primaryCloseTime;
      });
      if (series.length < 50) return [{ timeframe, status: 'unavailable' as const,
        reason: series.length ? `Only ${series.length} completed ${timeframe} candles were available by the primary candle close; 50 are required.`
          : `No ${timeframe} candle was complete by the primary candle close.` }];
      const htf = makeTrend({ ...context, candles: series, timeframe, candlesByTimeframe: undefined }, asOf).snapshot;
      return [{
        timeframe,
        status: 'available' as const,
        direction: htf.direction,
        strength: htf.strength,
        regime: htf.regime,
        alignmentWithPrimary: htf.direction === snapshot.direction ? 'aligned' as const
          : htf.direction === 'neutral' || snapshot.direction === 'neutral' ? 'neutral' as const
            : 'opposed' as const,
      }];
    });
    if (multiTimeframe.length) {
      snapshot.multiTimeframe = multiTimeframe;
      const preferred = multiTimeframe.find((item) => item.status === 'available' && item.timeframe === '1d')
        ?? multiTimeframe.find((item) => item.status === 'available' && item.timeframe === '4h')
        ?? multiTimeframe.find((item) => item.status === 'available');
      snapshot.higherTimeframe = preferred?.status === 'available'
        ? { status: 'available', timeframe: preferred.timeframe, direction: preferred.direction, strength: preferred.strength,
          regime: preferred.regime, alignmentWithPrimary: preferred.alignmentWithPrimary }
        : { status: 'unavailable', reason: multiTimeframe.map((item) => item.status === 'unavailable' ? item.reason : '').filter(Boolean).join(' ') || 'No usable completed higher-timeframe series was supplied.' };
    }
    const latest = context.candles.at(-1);
    const volatilityState = snapshot.volatility;
    const momentumState = rsiValue === undefined ? 'unknown'
      : rsiValue >= 55 ? 'bullish' : rsiValue <= 45 ? 'bearish' : 'neutral';
    const regimeCandidates = [structure.state, snapshot.regime, `${snapshot.volatility}-volatility`];
    const price = latest?.close;
    const support = structure.lows.filter((point) => point.value <= (price ?? -Infinity)).sort((a,b) => b.value-a.value)[0];
    const resistance = structure.highs.filter((point) => point.value >= (price ?? Infinity)).sort((a,b) => a.value-b.value)[0];
    const breaking = structure.lastBreakout?.lifecycle === 'confirmed_break';
    const location: MarketContextAnalysis['chartRead']['location'] = breaking ? 'breaking_out'
      : support && price && (price-support.value)/price < 0.01 ? 'at_support'
        : resistance && price && (resistance.value-price)/price < 0.01 ? 'at_resistance' : 'mid-range';
    const bias = snapshot.direction === 'up' ? 'bullish' : snapshot.direction === 'down' ? 'bearish' : 'neutral';
    const suggestedSetup: MarketContextAnalysis['chartRead']['suggestedSetup'] = breaking ? 'breakout'
      : snapshot.regime === 'trending' && location === 'at_support' && bias === 'bullish' || snapshot.regime === 'trending' && location === 'at_resistance' && bias === 'bearish' ? 'pullback-continuation'
        : ['ranging', 'compression'].includes(snapshot.regime) ? 'mean-reversion' : null;
    const level = location === 'at_support' ? support?.value : location === 'at_resistance' ? resistance?.value : undefined;
    const chartRead = { bias, location, suggestedSetup, summary: `${snapshot.direction === 'up' ? 'Uptrend' : snapshot.direction === 'down' ? 'Downtrend' : 'Neutral trend'} on ${context.timeframe}; price ${location.replaceAll('_', ' ')}${level ? ` near ${level}` : ''}${suggestedSetup ? `; watching for ${suggestedSetup.replaceAll('-', ' ')} confirmation` : '; waiting for a directional trigger'}.` } as const;
    const result: MarketContextAnalysis = {
      chartRead,
      trendState: structure.state, volatilityState, momentumState, sessionContext: 'unknown', regimeCandidates,
      latestPrice: latest?.close, atr: atrValue, atrPct: atrValue !== undefined && latest && latest.close > 0 ? atrValue / latest.close : undefined,
      rsi: rsiValue, contextVersion: ENGINE_VERSION, trend: snapshot,
    };
    const warnings = snapshot.direction === 'unknown' ? snapshot.reasons : [];
    return {
      engineName: ENGINE_NAME, engineVersion: ENGINE_VERSION, timestamp: asOf, inputContextId: context.inputContextId,
      status: snapshot.direction === 'unknown' || context.dataState === 'stale' || context.dataState === 'failed' ? 'degraded' : 'ok',
      result, confidence: snapshot.confidence, evidence: evidenceFor(snapshot), warnings, latencyMs: performance.now() - startedAt,
    };
  },
};
