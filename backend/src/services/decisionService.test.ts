import { describe, expect, it } from 'vitest';
import type { Candle } from '../../../src/lib/types';
import { analyze } from './decisionService';

const candles: Candle[] = Array.from({ length: 240 }, (_, index) => {
  const close = 100 + index * 0.4;
  return { time: Math.floor(Date.now() / 3_600_000) * 3_600 - (240 - index) * 3_600,
    open: close - 0.1, high: close + 0.3, low: close - 0.3, close, volume: 1_000 };
});

describe('decision service risk context', () => {
  it('analyzes without loading or requiring a paper account', async () => {
    const { decision } = await analyze({
      symbol: 'BTCUSD', timeframe: '1h', candles, candleClosure: 'verified_closed', dataState: 'ready',
      dataSource: { provider: 'test', fetchedAt: Date.now(), datasetId: 'healthy-dataset' },
    });

    expect(decision.result.stages.riskApproval.status).toBe('not_applicable');
    expect(decision.result.stages.riskApproval.reasons.join(' ')).toMatch(/no account or execution/i);
  });
});
