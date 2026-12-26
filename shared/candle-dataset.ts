export interface CandleFingerprintInput {
  time: number;
  closeTime?: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Stable SHA-256 identity for the exact ordered OHLCV series used by analysis. */
export async function fingerprintCandleDataset(
  symbol: string,
  timeframe: string,
  candles: readonly CandleFingerprintInput[],
): Promise<string> {
  if (!/^[A-Z0-9._-]{1,20}$/.test(symbol) || !/^(1m|3m|5m|15m|30m|1h|4h|1d|1w|1M)$/.test(timeframe)
    || candles.length < 60 || candles.length > 1000) {
    throw new Error('Invalid candle dataset identity input.');
  }
  let previousTime = 0;
  const rows = candles.map((candle, index) => {
    const values = [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume];
    if (!values.every(Number.isFinite) || (candle.closeTime !== undefined && (!Number.isSafeInteger(candle.closeTime) || candle.closeTime <= candle.time))
      || !Number.isSafeInteger(candle.time) || candle.time <= previousTime
      || candle.open <= 0 || candle.high <= 0 || candle.low <= 0 || candle.close <= 0 || candle.volume < 0
      || candle.high < Math.max(candle.open, candle.close, candle.low)
      || candle.low > Math.min(candle.open, candle.close, candle.high)) {
      throw new Error(`Invalid candle dataset row at index ${index}.`);
    }
    previousTime = candle.time;
    return [candle.time, candle.closeTime ?? null, candle.open, candle.high, candle.low, candle.close, candle.volume];
  });
  const canonical = JSON.stringify(['quantum-candle-dataset-v1', symbol, timeframe, rows]);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `sha256:${hex}`;
}
