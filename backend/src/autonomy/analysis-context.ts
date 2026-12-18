import type { Candle, Timeframe } from '../../../src/lib/types';
import { candleSeconds } from '../trader/candle-math';
import { selectClosedCandles } from './candle-clock';

export type HigherTimeframeCandles = Partial<Record<'1h' | '4h' | '1d', Candle[]>>;

export function requiredHigherTimeframes(timeframe: Timeframe, configured: Timeframe[]): Array<'1h' | '4h' | '1d'> {
  const decisionTimeframes = ['1h', '4h', '1d'] as const;
  const nowSeconds = Date.now() / 1000;
  return decisionTimeframes.filter((candidate) => candleSeconds(candidate, nowSeconds) > candleSeconds(timeframe, nowSeconds)
    && configured.includes(candidate));
}

export function assembleHigherTimeframeCandles(
  input: Partial<Record<'1h' | '4h' | '1d', Candle[]>>,
  timeframe: Timeframe,
  configured: Timeframe[],
  nowMs = Date.now(),
): HigherTimeframeCandles {
  const output: HigherTimeframeCandles = {};
  for (const higher of requiredHigherTimeframes(timeframe, configured)) {
    const completed = selectClosedCandles(input[higher] ?? [], higher, nowMs);
    if (completed.length > 0) output[higher] = completed;
  }
  return output;
}
