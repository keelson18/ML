import type { Candle, Timeframe } from '../../../src/lib/types';
import { selectClosedCandles } from './candle-clock';

const TIMEFRAME_SECONDS: Record<Timeframe, number> = {
  '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1_800,
  '1h': 3_600, '4h': 14_400, '1d': 86_400, '1w': 604_800, '1M': 2_592_000,
};

export type HigherTimeframeCandles = Partial<Record<'1h' | '4h' | '1d', Candle[]>>;

export function requiredHigherTimeframes(timeframe: Timeframe, configured: Timeframe[]): Array<'1h' | '4h' | '1d'> {
  const decisionTimeframes = ['1h', '4h', '1d'] as const;
  return decisionTimeframes.filter((candidate) => TIMEFRAME_SECONDS[candidate] > TIMEFRAME_SECONDS[timeframe]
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
