import { useMemo, useState } from 'react';
import PriceChart from './PriceChart';
import { decisionPlanOverlay, detectedPatternsOverlay, movingAverageOverlay, signalMarkersOverlay, type DecisionPlanAnnotation, type PatternAnnotation } from './price-chart-overlays';
import { resolveThemeColors } from './price-chart-colors';
import type { Candle, Signal } from '../lib/types';
import type { SMCChartZone } from '../../backend/src/engines/decision-engine';

interface Props {
  candles: Candle[];
  theme: 'light' | 'dark';
  signals?: Signal[];
  signalTime?: number | null;
  detectedPatterns?: PatternAnnotation[];
  patternTime?: number | null;
  decisionPlan?: DecisionPlanAnnotation | null;
  smcZones?: SMCChartZone[];
  showOverlays?: boolean;
}

const EMPTY_SIGNALS: Signal[] = [];

export default function TradingTerminal({ candles, theme, signals = EMPTY_SIGNALS, signalTime = null, detectedPatterns = [], patternTime = null, decisionPlan = null, smcZones = [], showOverlays = true }: Props) {
  const [visibleKinds, setVisibleKinds] = useState<Record<SMCChartZone['kind'], boolean>>({
    order_block: true, fair_value_gap: true, liquidity_pool: true, dealing_range: true,
  });
  // Keep signal markers at the explicitly supplied closed-bar time alongside the trend overlay.
  const overlays = useMemo(() => {
    if (!showOverlays) return [];
    const average = movingAverageOverlay(candles, 20);
    const colors = resolveThemeColors(theme);
    const markers = signalMarkersOverlay(signals, signalTime, colors);
    const patternMarkers = detectedPatternsOverlay(detectedPatterns, patternTime, candles, colors);
    const planLines = decisionPlanOverlay(decisionPlan, colors);
    const visibleStart = candles[0]?.time ?? Number.NEGATIVE_INFINITY;
    const zones = smcZones.filter((zone) => visibleKinds[zone.kind]).map((zone) => ({ ...zone, startTime: Math.max(zone.startTime, visibleStart) }));
    return [
      ...(average ? [average] : []), ...(markers ? [markers] : []), ...(patternMarkers ? [patternMarkers] : []),
      ...(planLines ? [planLines] : []), ...(zones.length ? [{ type: 'zones' as const, data: zones }] : []),
    ];
  }, [candles, signals, signalTime, detectedPatterns, patternTime, decisionPlan, smcZones, visibleKinds, theme, showOverlays]);

  return <div className="flex h-full min-h-0 flex-col">
    {showOverlays && smcZones.length > 0 && <div className="shrink-0 border-b border-border/60 px-2 py-1.5">
      <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted">
        <legend className="sr-only">Chart zone visibility</legend>
        {([
          ['order_block', 'Order blocks'], ['fair_value_gap', 'Fair value gaps'],
          ['liquidity_pool', 'Liquidity pools'], ['dealing_range', 'Dealing range'],
        ] as const).map(([kind, label]) => <label key={kind} className="inline-flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" checked={visibleKinds[kind]} onChange={(event) => setVisibleKinds((current) => ({ ...current, [kind]: event.currentTarget.checked }))} />
          {label} <span>({smcZones.filter((zone) => zone.kind === kind).length})</span>
        </label>)}
      </fieldset>
      <details className="mt-1 text-[11px] text-muted">
        <summary className="cursor-pointer">Accessible SMC zone details ({smcZones.length})</summary>
        <ul className="mt-1 max-h-24 list-disc overflow-auto pl-5" aria-label="SMC zone descriptions">
          {smcZones.map((zone) => <li key={zone.id}>{zone.kind.replaceAll('_', ' ')} | {zone.direction} | {zone.timeframe} | {zone.configVersion} | {zone.status} | {zone.low} - {zone.high} | {new Date(zone.startTime * 1000).toLocaleString()} to chart close</li>)}
        </ul>
      </details>
    </div>}
    <div className="min-h-0 flex-1"><PriceChart candles={candles} theme={theme} overlays={overlays} /></div>
  </div>;
}
