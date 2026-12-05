import { adx } from '../../../src/lib/indicators/adx';
import { atr, efficiencyRatio, ema, macd, rsi, sma } from '../../../src/lib/indicators';
import { TREND_ENSEMBLE_CONFIG, type VolatilityLevel } from '../../../src/lib/trend';
import type { EngineContext, EngineEvidence, EngineResult, IntelligenceEngine } from './contracts';

export interface IndicatorAnalysis {
  latest: {
    sma20?: number; sma50?: number; sma200?: number; ema20?: number; rsi?: number; macd?: number; macdSignal?: number;
    macdHistogram?: number; atr?: number; atrPct?: number; adx?: number; adxSlope?: number; plusDI?: number; minusDI?: number;
    diSpread?: number; efficiencyRatio?: number;
  };
  momentumState: 'bullish' | 'bearish' | 'neutral' | 'unknown';
  volatilityState: VolatilityLevel;
}

const ENGINE_NAME = 'indicator-intelligence';
const ENGINE_VERSION = '2.0.0';
function finite(value: number | undefined): value is number { return value !== undefined && Number.isFinite(value); }
function median(values: number[]): number | undefined {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return undefined;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function evidenceFor(result: IndicatorAnalysis): EngineEvidence[] {
  const evidence: EngineEvidence[] = [];
  const latest = result.latest;
  if (latest.rsi !== undefined) evidence.push({ id: `${ENGINE_NAME}:rsi`, kind: 'calculated', source: 'RSI', correlationGroup: 'price-derived-momentum',
    direction: result.momentumState === 'bullish' ? 'bullish' : result.momentumState === 'bearish' ? 'bearish' : 'neutral', score: latest.rsi / 100,
    explanation: `RSI is ${latest.rsi.toFixed(2)}; momentum confirms or conflicts with other trend evidence.` });
  if (latest.atrPct !== undefined) evidence.push({ id: `${ENGINE_NAME}:atr`, kind: 'calculated', source: 'ATR', correlationGroup: 'volatility', direction: 'neutral',
    score: latest.atrPct, explanation: `ATR is ${latest.atrPct.toFixed(4)} of price; relative volatility is ${result.volatilityState}.` });
  if (latest.adx !== undefined) evidence.push({ id: `${ENGINE_NAME}:adx`, kind: 'calculated', source: 'ADX', correlationGroup: 'directional-movement-strength', direction: 'neutral',
    score: latest.adx / 100, explanation: `ADX ${latest.adx.toFixed(2)} measures trend strength, not direction.` });
  if (latest.diSpread !== undefined) evidence.push({ id: `${ENGINE_NAME}:di`, kind: 'calculated', source: 'DI spread', correlationGroup: 'directional-movement',
    direction: latest.diSpread > 0 ? 'bullish' : latest.diSpread < 0 ? 'bearish' : 'neutral', score: Math.min(1, Math.abs(latest.diSpread) / 30),
    explanation: `+DI minus -DI is ${latest.diSpread.toFixed(2)}.` });
  return evidence;
}

export const indicatorIntelligenceEngine: IntelligenceEngine<IndicatorAnalysis> = {
  name: ENGINE_NAME,
  version: ENGINE_VERSION,
  analyze(context: EngineContext): EngineResult<IndicatorAnalysis> {
    const startedAt = performance.now();
    const closes = context.candles.map((candle) => candle.close);
    const index = closes.length - 1;
    const sma20 = sma(closes, 20);
    const sma50 = sma(closes, 50);
    const sma200 = sma(closes, 200);
    const ema20 = ema(closes, 20);
    const rsiValues = rsi(closes, 14);
    const macdValues = macd(closes);
    const atrValues = atr(context.candles, TREND_ENSEMBLE_CONFIG.periods.atr);
    const movement = adx(context.candles, TREND_ENSEMBLE_CONFIG.periods.adx);
    const latestAtr = atrValues[index];
    const latestRsi = rsiValues[index];
    const latestAdx = movement.adx[index];
    const plusDI = movement.plusDI[index];
    const minusDI = movement.minusDI[index];
    const histogram = macdValues.hist[index];
    const efficiencyValues = efficiencyRatio(closes, TREND_ENSEMBLE_CONFIG.periods.efficiency);
    const latestPrice = closes[index];
    const atrBaseline = median(atrValues.slice(-101, -1));
    const atrRatio = finite(latestAtr) && atrBaseline !== undefined && atrBaseline > 0 ? latestAtr / atrBaseline : undefined;
    const volatilityState: VolatilityLevel = atrRatio === undefined ? 'unknown'
      : atrRatio >= TREND_ENSEMBLE_CONFIG.thresholds.atrExtremeRatio ? 'extreme'
        : atrRatio >= TREND_ENSEMBLE_CONFIG.thresholds.atrHighRatio ? 'high'
          : atrRatio <= TREND_ENSEMBLE_CONFIG.thresholds.atrLowRatio ? 'low' : 'normal';
    const macdReady = index >= 12 + 26 + 9 - 2;
    const momentumState = !finite(latestRsi) || !finite(histogram) || !macdReady ? 'unknown'
      : latestRsi > 50 && histogram > 0 ? 'bullish' : latestRsi < 50 && histogram < 0 ? 'bearish' : 'neutral';
    const result: IndicatorAnalysis = {
      latest: {
        ...(finite(sma20[index]) ? { sma20: sma20[index] } : {}), ...(finite(sma50[index]) ? { sma50: sma50[index] } : {}),
        ...(finite(sma200[index]) ? { sma200: sma200[index] } : {}), ...(index >= 19 && finite(ema20[index]) ? { ema20: ema20[index] } : {}),
        ...(finite(latestRsi) ? { rsi: latestRsi } : {}), ...(macdReady && finite(macdValues.macd[index]) ? { macd: macdValues.macd[index] } : {}),
        ...(macdReady && finite(macdValues.signal[index]) ? { macdSignal: macdValues.signal[index] } : {}),
        ...(macdReady && finite(histogram) ? { macdHistogram: histogram } : {}),
        ...(finite(latestAtr) ? { atr: latestAtr } : {}), ...(finite(latestAtr) && latestPrice! > 0 ? { atrPct: latestAtr / latestPrice! } : {}),
        ...(finite(latestAdx) ? { adx: latestAdx } : {}),
        ...(finite(latestAdx) && finite(movement.adx[index - 3]) ? { adxSlope: latestAdx - movement.adx[index - 3]! } : {}),
        ...(finite(plusDI) ? { plusDI } : {}), ...(finite(minusDI) ? { minusDI } : {}),
        ...(finite(plusDI) && finite(minusDI) ? { diSpread: plusDI - minusDI } : {}),
        ...(finite(efficiencyValues[index]) ? { efficiencyRatio: efficiencyValues[index] } : {}),
      },
      momentumState,
      volatilityState,
    };
    const warnings = [
      ...(closes.length < 34 ? ['MACD signal warm-up is incomplete.'] : []),
      ...(closes.length < 50 ? ['Medium-term moving average and full structure context are unavailable.'] : []),
      ...(closes.length < 200 ? ['Slow 200-period moving average is unavailable.'] : []),
      ...(result.latest.adx === undefined ? ['ADX and DI warm-up is incomplete.'] : []),
    ];
    return {
      engineName: ENGINE_NAME, engineVersion: ENGINE_VERSION, timestamp: new Date().toISOString(), inputContextId: context.inputContextId,
      status: warnings.length ? 'degraded' : 'ok', result,
      confidence: momentumState === 'unknown' ? 0 : 0.65, evidence: evidenceFor(result), warnings, latencyMs: performance.now() - startedAt,
    };
  },
};
