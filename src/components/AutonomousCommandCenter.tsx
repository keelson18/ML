import { Activity, ShieldCheck, Target, TrendingDown, TrendingUp } from 'lucide-react';
import TradingTerminal from './TradingTerminal';
import type { BackendDecision } from '../lib/backend-api';
import type { Candle, Market, Timeframe } from '../lib/types';
import { formatMarketPrice } from '../lib/markets';
import { confidenceColor, confidencePercent, confidenceTier } from '../lib/confidence-presentation';

interface Props {
  symbol: string; timeframe: Timeframe; candles: Candle[];
  candlesStale: boolean; priceIsLive: boolean; serverDecision: BackendDecision | null;
  serverDecisionError: string | null; markets: Pick<Market, 'symbol' | 'label' | 'baseAsset'>[];
  theme: 'light' | 'dark'; livePrice: number | null; loading: boolean;
}

export default function AutonomousCommandCenter({ symbol, timeframe, candles, candlesStale, priceIsLive, serverDecision, serverDecisionError, markets, theme, livePrice, loading }: Props) {
  const direction = !candlesStale && (serverDecision?.marketBias === 'buy' || serverDecision?.decision === 'BUY') ? 'bullish'
    : !candlesStale && (serverDecision?.marketBias === 'sell' || serverDecision?.decision === 'SELL') ? 'bearish' : 'consolidation';
  const directionLabel = direction === 'bullish' ? 'BULLISH BIAS' : direction === 'bearish' ? 'BEARISH BIAS' : 'NO DIRECTIONAL BIAS';
  const confidence = serverDecision && !candlesStale ? confidencePercent(serverDecision.confidence, serverDecision.confidencePct) : null;
  const decision = candlesStale ? 'NO_TRADE' : serverDecision?.decision ?? (serverDecisionError || !loading && candles.length === 0 ? 'DATA UNAVAILABLE' : 'ANALYSING');
  const decisionTone = decision === 'BUY' ? 'buy' : decision === 'SELL' ? 'sell' : 'consolidation';
  const decisionReason = candlesStale ? 'Analysis is paused. No new trade recommendation will be issued until market data can be verified.'
    : serverDecision?.stages?.finalDecision.reason
      ?? serverDecision?.reasoning
      ?? (serverDecisionError ? `Analysis unavailable: ${serverDecisionError.replace(/[.!?]+$/, '')}.` : 'Waiting for the canonical decision analysis.');
  return <section className="command-center" aria-label="Market intelligence command center">
    <div className="command-center-header"><div><h2>{symbol} <span>{timeframe} signal analysis</span></h2></div><div className="command-health"><span className={`health-dot ${serverDecision && !candlesStale ? 'live' : ''}`} />{candlesStale ? 'ANALYSIS PAUSED' : serverDecisionError ? 'ANALYSIS UNAVAILABLE' : serverDecision ? 'ANALYSIS READY' : loading ? 'LOADING' : 'AWAITING ANALYSIS'}</div></div>
    <div className="command-center-grid">
      <aside className="command-panel context-panel">
        <PanelTitle label={`MARKETS / ${timeframe.toUpperCase()} BIAS`} icon={<Activity className="h-3.5 w-3.5" />} />
        <div className="command-watchlist">{markets.slice(0, 6).map((market) => <div key={market.symbol} className={market.symbol === symbol ? 'is-active' : ''}><span>{market.baseAsset}</span><small>{market.symbol === symbol ? 'SELECTED' : market.label}</small></div>)}</div>
        <div className={`bias-badge ${direction}`}>{direction === 'bullish' ? <TrendingUp className="h-4 w-4" /> : direction === 'bearish' ? <TrendingDown className="h-4 w-4" /> : <Target className="h-4 w-4" />} {directionLabel}</div>
        <ContextRow label="Strategy" value={serverDecision?.strategy ?? 'Not selected'} />
        <ContextRow label={priceIsLive ? 'Current price' : 'Latest available'} value={formatMarketPrice(symbol, livePrice)} />
      </aside>
      <div className="command-chart"><div className="chart-caption"><span>PRICE ACTION · DETECTED PATTERNS</span><span className="flex items-center gap-2">{priceIsLive ? 'CURRENT' : 'LATEST AVAILABLE'} · {formatMarketPrice(symbol, livePrice)}</span></div><div className="command-chart-canvas">{candles.length > 0 ? <TradingTerminal candles={candles} theme={theme} showOverlays={false} /> : <div className="command-empty">{loading ? 'Loading market data' : 'No market data available'}</div>}</div></div>
      <aside className="command-panel evidence-panel">
        <PanelTitle label="DECISION EVIDENCE" icon={<ShieldCheck className="h-3.5 w-3.5" />} />
        <div className="evidence-meter"><div><span>CONFIDENCE SCORE</span><strong className={confidence === null ? 'text-muted' : confidenceColor(confidence)}>{confidence === null ? 'UNAVAILABLE' : `${confidence.toFixed(1)}% · ${confidenceTier(confidence).toUpperCase()}`}</strong></div><small>{serverDecision ? 'Backend decision-engine score; not a calibrated probability.' : 'Waiting for authoritative backend analysis.'}</small></div>
        {(!candlesStale ? serverDecision?.supportingEvidence ?? [] : []).map((item, index) => <Meter key={`${item.source}-${index}`} label={item.source} value={Math.max(0, Math.min(100, Math.round((item.score ?? 0) * 100)))} detail={item.explanation} />)}
        {!serverDecision?.supportingEvidence?.length && <div className="command-empty compact">Backend decision evidence will appear after analysis.</div>}
        {!candlesStale && serverDecision?.contradictions?.length ? <div className="mt-3 border-t border-border/60 pt-3"><p className="text-xs font-semibold text-warning">Conflicting evidence</p><ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-muted">{serverDecision.contradictions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div> : null}
        {!candlesStale && serverDecision?.decisionTrace && <details className="mt-3 border-t border-border/60 pt-3 text-xs">
          <summary className="cursor-pointer font-semibold">Decision trace</summary>
          <div className="mt-3 space-y-3 text-muted">
            <p>Context: {serverDecision.decisionTrace.marketContext.trend} trend, {serverDecision.decisionTrace.marketContext.volatility} volatility, {serverDecision.decisionTrace.marketContext.momentum} momentum; {serverDecision.decisionTrace.marketContext.regime} regime.</p>
            {serverDecision.decisionTrace.trendSnapshot && <div className="rounded-md border border-border/60 p-2">
              <p className="font-medium">{serverDecision.decisionTrace.trendSnapshot.strength} {serverDecision.decisionTrace.trendSnapshot.direction} · {serverDecision.decisionTrace.trendSnapshot.regime} · {serverDecision.decisionTrace.trendSnapshot.volatility} volatility</p>
              <p className="mt-1">{serverDecision.decisionTrace.trendSnapshot.timeframe} · evidence score {Math.round(serverDecision.decisionTrace.trendSnapshot.confidence * 100)}% (not a calibrated probability) · as of {new Date(serverDecision.decisionTrace.trendSnapshot.asOf).toLocaleString()}</p>
              <ul className="mt-1 list-disc space-y-1 pl-4">{Object.entries(serverDecision.decisionTrace.trendSnapshot.components).map(([key, value]) => <li key={key}>{key}: {value.score === null ? 'unavailable' : value.score.toFixed(2)} · {value.explanation}</li>)}</ul>
              {serverDecision.decisionTrace.trendSnapshot.lastConfirmedStructureEvent && <p className="mt-1">Last confirmed event: {serverDecision.decisionTrace.trendSnapshot.lastConfirmedStructureEvent.type} at {new Date(serverDecision.decisionTrace.trendSnapshot.lastConfirmedStructureEvent.confirmationTime * 1000).toLocaleString()}{serverDecision.decisionTrace.trendSnapshot.lastConfirmedStructureEvent.invalidation === undefined ? '' : ` · invalidation ${serverDecision.decisionTrace.trendSnapshot.lastConfirmedStructureEvent.invalidation}`}</p>}
              <p className="mt-1">{'reason' in serverDecision.decisionTrace.trendSnapshot.higherTimeframe ? serverDecision.decisionTrace.trendSnapshot.higherTimeframe.reason : `Higher timeframe: ${serverDecision.decisionTrace.trendSnapshot.higherTimeframe.direction} · ${serverDecision.decisionTrace.trendSnapshot.higherTimeframe.strength} · ${serverDecision.decisionTrace.trendSnapshot.higherTimeframe.alignmentWithPrimary}`}</p>
            </div>}
            <p>Selected strategy: {serverDecision.decisionTrace.selectedStrategy.name} ({serverDecision.decisionTrace.selectedStrategy.version}).</p>
            <p>Higher-timeframe context: {serverDecision.decisionTrace.higherTimeframe.reason}</p>
            <div><p className="font-medium">Strategy eligibility and result</p><ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">{serverDecision.decisionTrace.evaluatedStrategies.map((item) => <li key={item.id}><strong>{item.name} v{item.version} · {item.status.replaceAll('_', ' ')}:</strong> {item.reason}</li>)}</ul></div>
            {(serverDecision.decisionTrace.directionalSupport.buy.length > 0 || serverDecision.decisionTrace.directionalSupport.sell.length > 0) && <div><p className="font-medium">Directional strategy support</p><ul className="mt-1 space-y-1">{serverDecision.decisionTrace.directionalSupport.buy.map((item, index) => <li key={`buy-${index}`}>BUY: {item}</li>)}{serverDecision.decisionTrace.directionalSupport.sell.map((item, index) => <li key={`sell-${index}`}>SELL: {item}</li>)}</ul></div>}
            {serverDecision.decisionTrace.detectedPatterns.length > 0 && <div><p className="font-medium">Detected patterns</p><ul className="mt-1 list-disc space-y-1 pl-4">{serverDecision.decisionTrace.detectedPatterns.map((item, index) => <li key={`${item.name}-${index}`}>{item.name} ({item.direction}): {item.reason}</li>)}</ul></div>}
            {serverDecision.decisionTrace.strategyFailures.length > 0 && <div><p className="font-medium text-warning">Strategy detector failures</p><ul className="mt-1 list-disc space-y-1 pl-4">{serverDecision.decisionTrace.strategyFailures.map((item) => <li key={item.id}>{item.name}: {item.reason}</li>)}</ul></div>}
            <div><p className="font-medium">Decision gates</p><ul className="mt-1 space-y-1">{serverDecision.decisionTrace.gates.map((gate) => <li key={gate.name}><strong className={gate.passed ? 'text-success' : 'text-warning'}>{gate.passed ? 'Passed' : 'Blocked'} · {gate.name}:</strong> {gate.reason}</li>)}</ul></div>
          </div>
        </details>}
      </aside>
    </div>
    <div className="command-decision-bar"><div className={`command-decision decision-${decisionTone}`}><span>DECISION</span><strong>{decision}</strong></div><div className="decision-explanation">{decisionReason}</div><div className="decision-risk"><span>Setup</span><strong>{serverDecision?.stages?.setupDetection.status.replaceAll('_', ' ') ?? 'Not evaluated'}</strong></div><div className="decision-risk"><span>Entry confirmation</span><strong>{serverDecision?.stages?.entryConfirmation.status.replaceAll('_', ' ') ?? 'Unverified'}</strong></div><div className="decision-risk"><span>Risk scope</span><strong>Informational only</strong></div></div>
    {!candlesStale && serverDecision?.opportunity && <section className="mt-3 rounded-xl border border-primary/30 bg-primary/5 p-4" aria-label="Detected trade opportunity">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><p className="text-xs font-semibold uppercase tracking-wide text-primary">Detected opportunity · {serverDecision.opportunity.direction}</p><p className="mt-1 text-sm">{serverDecision.opportunity.status === 'TRIGGERED' ? 'Entry trigger confirmed on a closed candle.' : 'Setup identified. Waiting for its entry trigger.'}</p></div>
        <span className="rounded-full border border-border px-3 py-1 text-xs font-semibold">{serverDecision.opportunity.status}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6">
        <div><p className="text-xs text-muted">Entry zone</p><strong>{formatMarketPrice(symbol, serverDecision.opportunity.entryZone.low)} – {formatMarketPrice(symbol, serverDecision.opportunity.entryZone.high)}</strong></div>
        <div><p className="text-xs text-muted">Entry reference</p><strong>{formatMarketPrice(symbol, serverDecision.opportunity.entry)}</strong></div>
        <div><p className="text-xs text-muted">Protective stop</p><strong>{formatMarketPrice(symbol, serverDecision.opportunity.protectiveStop)}</strong></div>
        <div><p className="text-xs text-muted">Thesis invalidation</p><strong>{formatMarketPrice(symbol, serverDecision.opportunity.thesisInvalidation)}</strong></div>
        <div><p className="text-xs text-muted">Targets</p><strong>{serverDecision.opportunity.targets.map((target) => formatMarketPrice(symbol, target.price)).join(' / ')}</strong></div>
        <div><p className="text-xs text-muted">Gross R:R</p><strong>{serverDecision.opportunity.grossRiskReward.toFixed(2)}R</strong></div>
      </div>
      <p className="mt-3 text-xs text-muted">Trigger: {serverDecision.opportunity.trigger.kind.replaceAll('_', ' ')} {formatMarketPrice(symbol, serverDecision.opportunity.trigger.level)}.</p>
      {serverDecision.opportunity.blockers.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-warning">{serverDecision.opportunity.blockers.map((item, index) => <li key={index}>{item}</li>)}</ul>}
    </section>}
    {serverDecision && (decision === 'BUY' || decision === 'SELL') && serverDecision.entry !== undefined && serverDecision.invalidation !== undefined && <p className="decision-explanation text-xs">Structural plan · Entry {formatMarketPrice(symbol, serverDecision.entry)} · Invalidation {formatMarketPrice(symbol, serverDecision.invalidation)} · Targets {serverDecision.targets?.map((target) => formatMarketPrice(symbol, target.price)).join(', ') || 'Unavailable'}</p>}
    {serverDecisionError && <p role="status" className="decision-explanation text-xs text-warning">Backend decision analysis is unavailable: {serverDecisionError.replace(/[.!?]+$/, '')}.</p>}
    {serverDecision?.journalStatus === 'failed' && <p role="status" className="decision-explanation text-xs text-warning">Analysis completed, but its research journal event could not be saved.</p>}
  </section>;
}

function PanelTitle({ label, icon }: { label: string; icon: React.ReactNode }) { return <div className="command-panel-title"><span>{label}</span>{icon}</div>; }
function ContextRow({ label, value }: { label: string; value: string }) { return <div className="context-row"><span>{label}</span><strong>{value}</strong></div>; }
function Meter({ label, value, detail }: { label: string; value: number; detail?: string }) { return <div className="evidence-meter"><div><span>{label}</span><strong>{value}%</strong></div><div className="meter-track"><i style={{ width: `${value}%` }} /></div>{detail && <small>{detail}</small>}</div>; }
