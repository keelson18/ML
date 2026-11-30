import { useMemo } from 'react';
import { Activity, ShieldCheck, Target, TrendingDown, TrendingUp } from 'lucide-react';
import TradingTerminal from './TradingTerminal';
import type { BackendDecision } from '../lib/backend-api';
import type { Candle, Market, Recommendation, Signal, Timeframe } from '../lib/types';
import { formatMarketPrice } from '../lib/markets';
import { confidenceColor, confidencePercent, confidenceTier } from '../lib/confidence-presentation';

interface Props {
  symbol: string; timeframe: Timeframe; candles: Candle[]; signalTime: number | null;
  candlesStale: boolean; recommendation: Recommendation | null; serverDecision: BackendDecision | null;
  serverDecisionError: string | null; signals: Signal[]; markets: Pick<Market, 'symbol' | 'label' | 'baseAsset'>[];
  onSymbolChange: (symbol: string) => void; theme: 'light' | 'dark'; livePrice: number | null; loading: boolean;
}

export default function AutonomousCommandCenter({ symbol, timeframe, candles, signalTime, candlesStale, recommendation, serverDecision, serverDecisionError, signals, markets, onSymbolChange, theme, livePrice, loading }: Props) {
  const direction = serverDecision?.marketBias === 'Bullish_trend' || serverDecision?.decision === 'BUY' ? 'bullish'
    : serverDecision?.marketBias === 'Bearish_trend' || serverDecision?.decision === 'SELL' ? 'bearish'
      : !serverDecision && recommendation?.side === 'buy' ? 'bullish'
        : !serverDecision && recommendation?.side === 'sell' ? 'bearish' : 'consolidation';
  const directionLabel = direction === 'bullish' ? 'BULLISH BIAS' : direction === 'bearish' ? 'BEARISH BIAS' : 'NO DIRECTIONAL BIAS';
  const confidence = serverDecision ? confidencePercent(serverDecision.confidence, serverDecision.confidencePct)
    : recommendation ? confidencePercent(Math.abs(recommendation.score)) : null;
  const evidence = useMemo(() => signals.slice(0, 6), [signals]);
  const decision = serverDecision?.decision ?? 'NOT AVAILABLE';
  const decisionTone = decision === 'BUY' ? 'buy' : decision === 'SELL' ? 'sell' : 'consolidation';
  const decisionReason = serverDecision?.stages?.finalDecision.reason
    ?? serverDecision?.reasoning
    ?? (serverDecisionError ? `Analysis unavailable: ${serverDecisionError.replace(/[.!?]+$/, '')}.` : 'Waiting for the canonical decision analysis.');

  return <section className="command-center" aria-label="Market intelligence command center">
    <div className="command-center-header"><div><h2>{symbol} <span>{timeframe} signal analysis</span></h2></div><div className="command-health"><span className={`health-dot ${serverDecision && !candlesStale ? 'live' : ''}`} />{serverDecisionError ? 'ANALYSIS UNAVAILABLE' : serverDecision ? candlesStale ? 'DATA STALE' : 'ANALYSIS READY' : loading ? 'LOADING' : 'AWAITING ANALYSIS'}</div></div>
    <div className="command-center-grid">
      <aside className="command-panel context-panel">
        <PanelTitle label={`MARKETS / ${timeframe.toUpperCase()} BIAS`} icon={<Activity className="h-3.5 w-3.5" />} />
        <div className="command-watchlist">{markets.slice(0, 6).map((market) => <button key={market.symbol} type="button" className={market.symbol === symbol ? 'is-active' : ''} onClick={() => onSymbolChange(market.symbol)}><span>{market.baseAsset}</span><small>{market.symbol === symbol ? 'SELECTED' : market.label}</small></button>)}</div>
        <div className={`bias-badge ${direction}`}>{direction === 'bullish' ? <TrendingUp className="h-4 w-4" /> : direction === 'bearish' ? <TrendingDown className="h-4 w-4" /> : <Target className="h-4 w-4" />} {directionLabel}</div>
        <ContextRow label="Strategy" value={serverDecision?.strategy ?? recommendation?.contributors[0]?.source ?? 'Not selected'} />
        <ContextRow label="Market data" value={candlesStale ? 'Stale' : loading ? 'Loading' : candles.length ? 'Historical candles available' : 'Unavailable'} />
        <ContextRow label="Current price" value={formatMarketPrice(symbol, livePrice)} />
      </aside>
      <div className="command-chart"><div className="chart-caption"><span>PRICE ACTION</span><span className="flex items-center gap-2">{candlesStale && <span role="status" className="rounded border border-warning/30 px-1.5 py-0.5 text-warning">STALE</span>}{formatMarketPrice(symbol, livePrice)}</span></div><div className="command-chart-canvas">{candles.length > 0 ? <TradingTerminal candles={candles} theme={theme} signals={signals} signalTime={signalTime} /> : <div className="command-empty">{loading ? 'Loading market data' : 'No market data available'}</div>}</div></div>
      <aside className="command-panel evidence-panel">
        <PanelTitle label="DECISION EVIDENCE" icon={<ShieldCheck className="h-3.5 w-3.5" />} />
        <div className="evidence-meter"><div><span>CONFIDENCE SCORE</span><strong className={confidence === null ? 'text-muted' : confidenceColor(confidence)}>{confidence === null ? 'UNAVAILABLE' : `${confidence.toFixed(1)}% · ${confidenceTier(confidence).toUpperCase()}`}</strong></div><small>{serverDecision ? 'Backend decision-engine score; not a calibrated probability.' : 'Local strategy context only until backend analysis completes.'}</small></div>
        {(serverDecision?.supportingEvidence ?? evidence.map((signal) => ({ source: signal.strategy, score: signal.confidence, explanation: signal.reason }))).map((item, index) => <Meter key={`${item.source}-${index}`} label={item.source} value={Math.max(0, Math.min(100, Math.round((item.score ?? 0) * 100)))} detail={item.explanation} />)}
        {!evidence.length && !serverDecision?.supportingEvidence?.length && <div className="command-empty compact">Evidence will appear after analysis.</div>}
        {serverDecision?.contradictions?.length ? <div className="mt-3 border-t border-border/60 pt-3"><p className="text-xs font-semibold text-warning">Conflicting evidence</p><ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-muted">{serverDecision.contradictions.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul></div> : null}
      </aside>
    </div>
    <div className="command-decision-bar"><div className={`command-decision decision-${decisionTone}`}><span>DECISION</span><strong>{decision}</strong></div><div className="decision-explanation">{decisionReason}</div><div className="decision-risk"><span>Setup</span><strong>{serverDecision?.stages?.setupDetection.status.replaceAll('_', ' ') ?? 'Not evaluated'}</strong></div><div className="decision-risk"><span>Entry confirmation</span><strong>{serverDecision?.stages?.entryConfirmation.status.replaceAll('_', ' ') ?? 'Unverified'}</strong></div><div className="decision-risk"><span>Risk scope</span><strong>Informational only</strong></div></div>
    {serverDecisionError && <p role="status" className="decision-explanation text-xs text-warning">Backend decision analysis is unavailable: {serverDecisionError.replace(/[.!?]+$/, '')}.</p>}
    {serverDecision?.journalStatus === 'failed' && <p role="status" className="decision-explanation text-xs text-warning">Analysis completed, but its research journal event could not be saved.</p>}
  </section>;
}

function PanelTitle({ label, icon }: { label: string; icon: React.ReactNode }) { return <div className="command-panel-title"><span>{label}</span>{icon}</div>; }
function ContextRow({ label, value }: { label: string; value: string }) { return <div className="context-row"><span>{label}</span><strong>{value}</strong></div>; }
function Meter({ label, value, detail }: { label: string; value: number; detail?: string }) { return <div className="evidence-meter"><div><span>{label}</span><strong>{value}%</strong></div><div className="meter-track"><i style={{ width: `${value}%` }} /></div>{detail && <small>{detail}</small>}</div>; }
