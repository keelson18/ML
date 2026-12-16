import { useMemo } from 'react';
import PriceChart from './PriceChart';
import { decisionPlanOverlay, detectedPatternsOverlay, movingAverageOverlay, signalMarkersOverlay, type DecisionPlanAnnotation, type PatternAnnotation } from './price-chart-overlays';
import { resolveThemeColors } from './price-chart-colors';
import type { Candle, Signal } from '../lib/types';

interface Props {
  candles: Candle[];
  theme: 'light' | 'dark';
  signals?: Signal[];
  signalTime?: number | null;
  detectedPatterns?: PatternAnnotation[];
  patternTime?: number | null;
  decisionPlan?: DecisionPlanAnnotation | null;
}

const EMPTY_SIGNALS: Signal[] = [];

export default function TradingTerminal({ candles, theme, signals = EMPTY_SIGNALS, signalTime = null, detectedPatterns = [], patternTime = null, decisionPlan = null }: Props) {
  // Keep signal markers at the explicitly supplied closed-bar time alongside the trend overlay.
  const overlays = useMemo(() => {
    const average = movingAverageOverlay(candles, 20);
    const colors = resolveThemeColors(theme);
    const markers = signalMarkersOverlay(signals, signalTime, colors);
    const patternMarkers = detectedPatternsOverlay(detectedPatterns, patternTime, candles, colors);
    const planLines = decisionPlanOverlay(decisionPlan, colors);
    return [...(average ? [average] : []), ...(markers ? [markers] : []), ...(patternMarkers ? [patternMarkers] : []), ...(planLines ? [planLines] : [])];
  }, [candles, signals, signalTime, detectedPatterns, patternTime, decisionPlan, theme]);

  return <PriceChart candles={candles} theme={theme} overlays={overlays} />;
}
