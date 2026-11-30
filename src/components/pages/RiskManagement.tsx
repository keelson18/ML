import { AlertTriangle, CheckCircle2, Shield } from 'lucide-react';
import PageFrame from '../PageFrame';

const controls = [
  { title: 'Closed-candle verification', description: 'Analysis is based on completed candles. Forming or unverified candles cannot confirm an actionable directional signal.' },
  { title: 'Market-data freshness', description: 'Stale or unavailable market data blocks signal publication. The worker uses provider data and does not create replacement candles.' },
  { title: 'Contradiction checks', description: 'Conflicting evidence is evaluated before a directional decision. High-severity contradictions block it; medium contradictions keep the result at WATCH.' },
  { title: 'Confidence threshold', description: 'BUY or SELL recommendations require confidence of at least 55% plus the decision gates. The score is not a calibrated probability or a return forecast.' },
];

export default function RiskManagement() {
  return <PageFrame title="Analysis Guardrails" eyebrow="Signal safety" icon={Shield}
    description="Review the safeguards applied to informational market analysis. This system does not track an account, portfolio, orders, or positions.">
    <section className="rounded-xl border border-warning/30 bg-warning/5 p-4" role="note">
      <div className="flex items-start gap-3"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" /><div><h2 className="text-sm font-semibold">No portfolio risk state</h2><p className="mt-1 text-xs leading-5 text-muted">Account exposure, daily loss, position sizing, and drawdown are not applicable because the product generates market intelligence only. No account or simulated balance is used to qualify signals.</p></div></div>
    </section>
    <section className="grid gap-3 lg:grid-cols-2" aria-label="Signal analysis controls">
      {controls.map((control) => <article key={control.title} className="rounded-xl border border-border bg-surface p-4">
        <div className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-primary" /><h2 className="text-sm font-semibold">{control.title}</h2></div>
        <p className="mt-2 text-xs leading-5 text-muted">{control.description}</p>
      </article>)}
    </section>
    <p className="text-xs text-muted">Decision evidence and reasons are available on Signal Intelligence. These checks do not guarantee a profitable outcome.</p>
  </PageFrame>;
}
