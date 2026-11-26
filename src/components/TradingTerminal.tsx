import { useMemo } from 'react';
import PriceChart from './PriceChart';
import { movingAverageOverlay, signalMarkersOverlay } from './price-chart-overlays';
import { resolveThemeColors } from './price-chart-colors';
import type { Candle, Signal } from '../lib/types';

interface Props {
  candles: Candle[];
  theme: 'light' | 'dark';
  signals?: Signal[];
  signalTime?: number | null;
}

const EMPTY_SIGNALS: Signal[] = [];

export default function TradingTerminal({ candles, theme, signals = EMPTY_SIGNALS, signalTime = null }: Props) {
  // Keep signal markers at the explicitly supplied closed-bar time alongside the trend overlay.
  const overlays = useMemo(() => {
    const average = movingAverageOverlay(candles, 20);
    const markers = signalMarkersOverlay(signals, signalTime, resolveThemeColors(theme));
    return [...(average ? [average] : []), ...(markers ? [markers] : [])];
  }, [candles, signals, signalTime, theme]);

  return <PriceChart candles={candles} theme={theme} overlays={overlays} />;
}
