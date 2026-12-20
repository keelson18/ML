import { createHash } from 'node:crypto';
import type { Timeframe } from '../../../src/lib/types';

export function marketAnalysisIdempotencyKey(input: {
  symbol: string;
  timeframe: Timeframe;
  candleTime: string;
  engineVersions: Record<string, string>;
}): string {
  const versions = Object.entries(input.engineVersions).sort(([left], [right]) => left.localeCompare(right));
  return createHash('sha256').update(JSON.stringify([input.symbol, input.timeframe, input.candleTime, versions])).digest('hex');
}
