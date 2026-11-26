import type { Candle, Signal, Side, Timeframe, Recommendation, MLPrediction } from './types';

// Combine strategy signals and an optional model prediction into the Dashboard recommendation.
export function combineSignals(
  signals: Signal[],
  ml: MLPrediction | null,
  candles: Candle[],
  symbol: string,
  timeframe: Timeframe,
): Recommendation {
  const contributors: Recommendation['contributors'] = [];
  let weighted = 0;
  let totalWeight = 0;

  for (const signal of signals) {
    const weight = signal.confidence;
    const value = signal.side === 'buy' ? 1 : signal.side === 'sell' ? -1 : 0;
    weighted += value * weight;
    totalWeight += weight;
    contributors.push({ source: signal.strategy, side: signal.side, weight, confidence: signal.confidence, reason: signal.reason });
  }

  if (ml) {
    const mlWeight = ml.confidence === 'high' ? 0.8 : ml.confidence === 'medium' ? 0.6 : 0.4;
    const mlValue = ml.prediction === 'up' ? 1 : ml.prediction === 'down' ? -1 : 0;
    weighted += mlValue * mlWeight;
    totalWeight += mlWeight;
    contributors.push({
      source: `ML Model v${ml.model_version}`,
      side: ml.prediction === 'up' ? 'buy' : ml.prediction === 'down' ? 'sell' : 'neutral',
      weight: mlWeight,
      confidence: ml.probability,
      reason: `p=${ml.probability.toFixed(2)}, ${ml.expected_move_pct === null ? 'expected move unavailable' : `calibrated move ${ml.expected_move_pct.toFixed(2)}%`}`,
    });
  }

  const score = totalWeight > 0 ? weighted / totalWeight : 0;
  const side: Side = score > 0.15 ? 'buy' : score < -0.15 ? 'sell' : 'neutral';
  let stopLoss: number | undefined;
  let takeProfit: number | undefined;
  let entry: number | undefined;
  let atrVal: number | undefined;
  if (candles.length >= 20) {
    const last = candles[candles.length - 1];
    entry = last.close;
    const trueRanges: number[] = [];
    for (let i = 1; i < candles.length; i++) {
      const high = candles[i].high, low = candles[i].low, previousClose = candles[i - 1].close;
      trueRanges.push(Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose)));
    }
    const recentRanges = trueRanges.slice(-14);
    atrVal = recentRanges.reduce((sum, range) => sum + range, 0) / recentRanges.length;
    const direction = side === 'buy' ? 1 : side === 'sell' ? -1 : 0;
    if (direction !== 0) {
      stopLoss = entry - direction * atrVal * 1.5;
      takeProfit = entry + direction * atrVal * 3;
    }
  }

  return { symbol, timeframe, side, score, contributors, stopLoss, takeProfit, entry, atr: atrVal, updatedAt: Date.now() };
}
