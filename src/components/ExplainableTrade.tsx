import { Info, TrendingUp, Shield, Target, AlertTriangle, BarChart3, type LucideIcon } from 'lucide-react';
import type { Recommendation, Signal } from '../lib/types';
import type { ChartPaperTrade } from '../lib/backend-api';
import { confidenceColor, confidencePercent } from '../lib/confidence-presentation';

interface Props {
  recommendation?: Recommendation;
  signals?: Signal[];
  onClose?: () => void;
  trade?: ChartPaperTrade;
  planId?: string;
  confidence?: string;
  engineVersions?: Record<string, string>;
}

export default function ExplainableTrade({ recommendation, signals = [], onClose, trade, planId, confidence, engineVersions }: Props) {
  const tradeConfidence = confidence ?? (trade?.confidenceAtEntry === undefined ? undefined : `${confidencePercent(trade.confidenceAtEntry).toFixed(1)}%`);
  const confidenceDisplay = tradeConfidence === undefined ? 'Not recorded' : formatConfidence(tradeConfidence);
  if (trade) return <div className="bg-surface border border-border rounded-xl p-4 shadow-card" aria-label="Explainable paper trade">
    <div className="flex items-center justify-between mb-3"><h3 className="text-sm font-semibold text-text">Explainable trade · {trade.symbol}</h3>
      {onClose && <button onClick={onClose} className="min-h-11 min-w-11 rounded-lg text-sm text-muted hover:text-text">Close</button>}</div>
    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm text-muted">
      <dt>Order ID</dt><dd className="truncate text-text">{trade.orderId ?? 'Not recorded'}</dd>
      <dt>Position ID</dt><dd className="truncate text-text">{trade.positionId}</dd>
      <dt>Side · quantity</dt><dd className="text-text">{trade.side.toUpperCase()} · {trade.quantity}</dd>
      <dt>Entry fill</dt><dd className="tabular-nums text-text">{trade.entryPrice}</dd>
      <dt>Requested / fill entry</dt><dd className="tabular-nums text-text">{trade.requestedEntryPrice ?? 'Not recorded'} / {trade.entryPrice}</dd>
      <dt>Fees · slippage</dt><dd className="tabular-nums text-text">{trade.fees} · {trade.slippage}</dd>
      <dt>Exit reason</dt><dd className="text-text">{trade.exitReason ?? (trade.id.startsWith('open:') ? 'OPEN' : 'CLOSED')}</dd>
      <dt>Plan / entry confidence</dt><dd className="text-text">{planId ?? 'Not linked'} · {confidenceDisplay}</dd>
      <dt>Engine versions</dt><dd className="break-words text-text">{Object.entries(engineVersions ?? trade.engineVersions ?? { execution: trade.executionVersion }).map(([name, version]) => `${name} ${version}`).join(', ')}</dd>
    </dl>
  </div>;
  if (!recommendation) return null;
  const isBullish = recommendation.side === 'buy';
  const isBearish = recommendation.side === 'sell';

  return (
    <div className="bg-surface border border-border rounded-xl p-4 shadow-card animate-fade-in">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-sm font-semibold flex items-center gap-2 text-text">
          <Info className="w-4 h-4 text-primary" />
          Explainable Trade
        </h3>
        {onClose && (
          <button onClick={onClose} className="text-muted hover:text-text text-xs font-medium transition-colors">Close</button>
        )}
      </div>

      <Section icon={BarChart3} title="1. Market Condition Rationale" color="text-primary">
        <p className="text-sm text-text">
          The recommendation is <strong className={isBullish ? 'text-success' : isBearish ? 'text-danger' : ''}>
          {recommendation.side.toUpperCase()}</strong> with a score of <strong>{(recommendation.score * 100).toFixed(1)}%</strong>.
        </p>
        <p className="text-xs text-muted mt-1">
          {recommendation.contributors.length} signals contributed to this decision.
        </p>
      </Section>

      <Section icon={TrendingUp} title="2. Indicators & Triggers" color="text-success">
        <div className="space-y-1.5">
          {signals.map((s, i) => (
            <div key={i} className="flex items-start gap-2 text-xs py-0.5">
              <span className={`font-medium ${s.side === 'buy' ? 'text-success' : s.side === 'sell' ? 'text-danger' : 'text-muted'}`}>
                {s.strategy}:
              </span>
              <span className="text-muted">{s.reason}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section icon={BarChart3} title="3. Confidence Score" color="text-warning">
        <div className="space-y-2">
          {recommendation.contributors.map((c, i) => (
            <div key={i} className="flex items-center gap-2 text-xs">
              <div className="w-24 truncate text-muted">{c.source}</div>
              <div className="flex-1 h-1.5 bg-border rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${confidenceColor(confidencePercent(c.confidence)).replace('text-', 'bg-')}`}
                  style={{ width: `${c.confidence * 100}%` }}
                />
              </div>
              <span className={`tabular-nums w-12 text-right font-medium ${confidenceColor(confidencePercent(c.confidence))}`}>{confidencePercent(c.confidence).toFixed(1)}%</span>
            </div>
          ))}
        </div>
      </Section>

      <Section icon={Shield} title="4. Risk Assessment" color="text-danger">
        <div className="grid grid-cols-2 gap-2.5 text-xs">
          {recommendation.atr && (
            <>
              <div className="bg-bg/40 rounded-lg p-2.5 border border-border/40">
                <div className="text-muted mb-0.5">ATR (14)</div>
                <div className="font-medium tabular-nums text-text">{recommendation.atr.toFixed(2)}</div>
              </div>
              <div className="bg-bg/40 rounded-lg p-2.5 border border-border/40">
                <div className="text-muted mb-0.5">Volatility</div>
                <div className="font-medium text-text">{recommendation.atr > 0 ? 'Moderate' : 'Low'}</div>
              </div>
            </>
          )}
        </div>
      </Section>

      {recommendation.stopLoss && recommendation.entry && (
        <Section icon={Shield} title="5. Stop Loss Reasoning" color="text-danger">
          <p className="text-xs text-muted">
            SL placed at <strong className="text-danger">${recommendation.stopLoss.toFixed(2)}</strong>
            {' '}({(Math.abs(recommendation.stopLoss - recommendation.entry) / recommendation.entry * 100).toFixed(2)}% from entry).
            Based on <strong>1.5× ATR</strong> below entry, providing room for market noise while limiting downside.
          </p>
        </Section>
      )}

      {recommendation.takeProfit && recommendation.entry && (
        <Section icon={Target} title="6. Take Profit Reasoning" color="text-success">
          <p className="text-xs text-muted">
            TP set at <strong className="text-success">${recommendation.takeProfit.toFixed(2)}</strong>
            {' '}({(Math.abs(recommendation.takeProfit - recommendation.entry) / recommendation.entry * 100).toFixed(2)}% from entry).
            Risk:Reward ratio of <strong>1:3</strong>.
          </p>
        </Section>
      )}

      <Section icon={AlertTriangle} title="7. Alternative Scenarios" color="text-warning">
        <ul className="text-xs text-muted space-y-1 list-disc pl-4">
          <li><strong>Invalidation:</strong> Price closes {isBullish ? 'below' : 'above'} stop loss level</li>
          <li><strong>Partial:</strong> Scale out 50% at 1:1.5 R:R, let rest run</li>
          <li><strong>Add-on:</strong> If price continues favorably, add on pullback to key moving average</li>
        </ul>
      </Section>
    </div>
  );
}

function formatConfidence(value: string): string {
  const raw = value.trim();
  const numeric = Number.parseFloat(raw.replace(/%$/, ''));
  if (!Number.isFinite(numeric)) return raw;
  const percent = confidencePercent(raw.endsWith('%') ? numeric / 100 : numeric <= 1 ? numeric : numeric / 100);
  return `${percent.toFixed(1)}%`;
}

function Section({ icon: Icon, title, color, children }: { icon: LucideIcon; title: string; color: string; children: React.ReactNode }) {
  return (
    <div className="mb-4 pb-4 border-b border-border/40 last:border-b-0 last:mb-0 last:pb-0">
      <div className="flex items-center gap-1.5 mb-2">
        <Icon className={`w-3.5 h-3.5 ${color}`} />
        <h4 className="text-xs font-semibold text-text">{title}</h4>
      </div>
      {children}
    </div>
  );
}
