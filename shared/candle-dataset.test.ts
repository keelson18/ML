import { describe, expect, it } from 'vitest';
import { fingerprintCandleDataset } from './candle-dataset';

const candles = Array.from({ length: 60 }, (_, index) => ({
  time: 1_800_000_000 + index * 3600,
  open: 100,
  high: 101,
  low: 99,
  close: 100,
  volume: 10,
}));

describe('candle dataset fingerprint', () => {
  it('is deterministic for the same ordered OHLCV series', async () => {
    const first = await fingerprintCandleDataset('BTCUSD', '1h', candles);
    const second = await fingerprintCandleDataset('BTCUSD', '1h', candles.map((candle) => ({ ...candle })));
    expect(first).toBe(second);
    expect(first).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it('changes when any OHLCV value changes', async () => {
    const original = await fingerprintCandleDataset('BTCUSD', '1h', candles);
    const changed = candles.map((candle, index) => index === 20 ? { ...candle, close: 100.5 } : candle);
    expect(await fingerprintCandleDataset('BTCUSD', '1h', changed)).not.toBe(original);
  });

  it('changes when candle ordering or timeframe changes', async () => {
    const original = await fingerprintCandleDataset('BTCUSD', '1h', candles);
    const reordered = [...candles].reverse();
    await expect(fingerprintCandleDataset('BTCUSD', '1h', reordered)).rejects.toThrow();
    expect(await fingerprintCandleDataset('BTCUSD', '4h', candles)).not.toBe(original);
  });

  it('includes explicit candle close times in the dataset identity', async () => {
    const withCloseTime = candles.map((candle) => ({ ...candle, closeTime: candle.time + 3599 }));
    const changedCloseTime = withCloseTime.map((candle, index) => index === 10 ? { ...candle, closeTime: candle.closeTime + 1 } : candle);
    expect(await fingerprintCandleDataset('BTCUSD', '1h', changedCloseTime))
      .not.toBe(await fingerprintCandleDataset('BTCUSD', '1h', withCloseTime));
    const invalid = withCloseTime.map((candle, index) => index === 10 ? { ...candle, closeTime: candle.time } : candle);
    await expect(fingerprintCandleDataset('BTCUSD', '1h', invalid)).rejects.toThrow();
  });

  it('rejects malformed and incomplete series', async () => {
    await expect(fingerprintCandleDataset('BTCUSD', '1h', candles.slice(0, 59))).rejects.toThrow();
    const malformed = candles.map((candle, index) => index === 10 ? { ...candle, high: 90 } : candle);
    await expect(fingerprintCandleDataset('BTCUSD', '1h', malformed)).rejects.toThrow();
  });
});
