import { Activity, ArrowDownRight, ArrowRight, BarChart3, BrainCircuit, Check, ChevronDown, Compass, Database, Eye, Fingerprint, Gauge, Globe2, HelpCircle, Layers3, ShieldCheck, Waypoints } from 'lucide-react';
import { Button } from '../ui';

const capabilities = [
  { number: '01', icon: Waypoints, title: 'Market intelligence', text: 'Read market structure, trend, and regime context across the timeframes supported by each configured provider.' },
  { number: '02', icon: Layers3, title: 'Strategy intelligence', text: 'Review registered strategies, technical evidence, and market conditions with their actual eligibility and evaluation state.' },
  { number: '03', icon: BrainCircuit, title: 'Explainable decisions', text: 'Inspect evidence behind BUY, SELL, or NO_TRADE assessments, including confidence and uncertainty where available.' },
  { number: '04', icon: Compass, title: 'Research and validation', text: 'Explore backtests and recorded signal outcomes against subsequent verified market data.' },
  { number: '05', icon: Activity, title: 'Market monitoring', text: 'Follow provider health, data freshness, and analysis lifecycle when those states are reported by the system.' },
];

const steps = [
  { number: '01', title: 'Observe', icon: Eye, text: 'Start with market data from configured providers and inspect its availability and freshness.' },
  { number: '02', title: 'Investigate', icon: Waypoints, text: 'Examine structure, trend, indicators, and market conditions in context.' },
  { number: '03', title: 'Analyze', icon: BrainCircuit, text: 'Bring the available evidence into one assessment with its reasoning visible.' },
  { number: '04', title: 'Validate', icon: Check, text: 'Compare recorded analysis with later verified data and completed research.' },
  { number: '05', title: 'Learn', icon: Gauge, text: 'Review findings and their validation status before they inform future research.' },
];

const markets = [
  { name: 'Cryptocurrencies', provider: 'Binance.US', icon: Activity, detail: 'Active USD Spot pairs; stablecoin-quoted pairs are excluded.' },
  { name: 'Forex', provider: 'Twelve Data', icon: Globe2, detail: 'Availability depends on server-side provider configuration.' },
  { name: 'Commodities', provider: 'Twelve Data', icon: Database, detail: 'Instrument coverage and freshness depend on configured access.' },
  { name: 'Indices', provider: 'Massive', icon: BarChart3, detail: 'Only instruments with a verified source mapping are supported.' },
  { name: 'Stocks', provider: 'Massive', icon: Layers3, detail: 'Coverage follows the configured provider and instrument registry.' },
];

const faqItems = [
  { question: 'What is the ML Trading Intelligence Platform?', answer: 'It is a research workspace for market context, strategy analysis, signal evidence, backtesting, risk review, and related learning workflows.' },
  { question: 'Which markets does it support?', answer: 'The provider architecture covers cryptocurrencies, forex, commodities, indices, and stocks. Availability depends on configured providers, eligible instruments, and current data health.' },
  { question: 'Does the platform execute trades?', answer: 'No. It provides research and decision intelligence. It does not place live broker orders or execute real-money trades.' },
  { question: 'How does its AI analysis work?', answer: 'The decision workflow combines available market and strategy evidence into an assessment. The application exposes the supporting evidence and uncertainty where the backend provides them; it does not promise predictive accuracy.' },
  { question: 'Does it use indicators and strategies?', answer: 'Yes. The application includes indicator and strategy research workflows. Availability and evaluation state are shown from the configured strategy registry and backend responses.' },
  { question: 'What is market regime detection?', answer: 'Regime detection describes broader market conditions to help place price action and strategy evidence in context. It is one input to analysis, not a guarantee about future movement.' },
  { question: 'How does the research and learning process work?', answer: 'The platform supports strategy research, backtests, and recorded signal outcome evaluation. Learning and knowledge states are presented only when the system has persisted them.' },
  { question: 'How reliable is the market data?', answer: 'Data comes from configured third-party providers. Instrument availability, coverage, and freshness can vary; the platform reports provider state where available and does not imply universal coverage.' },
  { question: 'Can I create an account?', answer: 'Yes. Use Get started to open the existing account registration flow.' },
];

interface AuthActions { onSignIn: () => void; onSignUp: () => void }

export function CapabilitySection() {
  return (
    <section className="marketing-section marketing-capabilities" id="intelligence" aria-labelledby="capabilities-title">
      <div className="marketing-section-heading" id="overview">
        <p className="marketing-kicker">A connected research workspace</p>
        <h2 id="capabilities-title">More context around every market question.</h2>
        <p>Move between market observation, explainable analysis, strategy research, and validation without hiding how the evidence was formed.</p>
      </div>
      <div className="capability-grid">
        {capabilities.map(({ number, icon: Icon, title, text }) => (
          <article className="capability-card" key={number}>
            <div className="capability-card-top"><span>{number}</span><Icon aria-hidden="true" /></div>
            <h3>{title}</h3><p>{text}</p>
            <span className="capability-card-rule" />
          </article>
        ))}
      </div>
      <p className="marketing-section-note"><ShieldCheck aria-hidden="true" /> Capabilities depend on available data, configuration, permissions, and completed backend workflows.</p>
    </section>
  );
}

export function IntelligenceWorkflow() {
  return (
    <section className="marketing-section marketing-workflow" id="research" aria-labelledby="workflow-title">
      <div className="workflow-intro">
        <p className="marketing-kicker">A reviewable process</p>
        <h2 id="workflow-title">From observation to evidence you can revisit.</h2>
        <p>Each stage keeps the source and state of analysis in view. No step guarantees a profitable outcome.</p>
      </div>
      <ol className="workflow-steps">
        {steps.map(({ number, title, icon: Icon, text }) => (
          <li key={number}>
            <span className="workflow-step-number">{number}</span>
            <span className="workflow-step-icon"><Icon aria-hidden="true" /></span>
            <h3>{title}</h3><p>{text}</p>
            {number !== '05' && <ArrowRight className="workflow-arrow" aria-hidden="true" />}
          </li>
        ))}
      </ol>
    </section>
  );
}

export function SupportedMarkets() {
  return (
    <section className="marketing-section marketing-markets" id="markets" aria-labelledby="markets-title">
      <div className="markets-heading">
        <div><p className="marketing-kicker">Coverage follows real providers</p><h2 id="markets-title">Research across supported markets.</h2></div>
        <p>Instrument availability and data freshness depend on provider configuration, verified mappings, and current service health.</p>
      </div>
      <ul className="market-provider-list">
        {markets.map(({ name, provider, icon: Icon, detail }) => (
          <li key={name}><span className="market-provider-icon"><Icon aria-hidden="true" /></span><span className="market-provider-name"><strong>{name}</strong><small>{detail}</small></span><span className="market-provider-source">{provider}</span><ArrowDownRight className="market-provider-arrow" aria-hidden="true" /></li>
        ))}
      </ul>
      <p className="markets-disclaimer"><Database aria-hidden="true" /> A listed asset class does not mean every instrument is available as a live feed.</p>
    </section>
  );
}

export function PlatformDifferentiators() {
  const principles = [
    ['Evidence over blind signals', 'Reasoning and uncertainty stay part of the review.'],
    ['Context over isolated indicators', 'Market structure and conditions help frame individual readings.'],
    ['Explainability over opaque predictions', 'Assessments are presented with their available evidence.'],
    ['Risk awareness over activity', 'Risk context remains visible throughout research.'],
    ['Validation over unsupported claims', 'Outcomes are evaluated against later verified data.'],
  ];
  return (
    <section className="marketing-section marketing-principles" id="methodology" aria-labelledby="principles-title">
      <div className="principles-heading"><Fingerprint aria-hidden="true" /><p className="marketing-kicker">How we think about analysis</p><h2 id="principles-title">A market view should be possible to question.</h2><p>Tools should make it easier to inspect assumptions, provider state, evidence, and risk—not ask you to trust a prediction on its own.</p></div>
      <ul>{principles.map(([title, text]) => <li key={title}><span><Check aria-hidden="true" /></span><div><strong>{title}</strong><p>{text}</p></div></li>)}</ul>
    </section>
  );
}

export function LandingFAQ() {
  return (
    <section className="marketing-section marketing-faq" id="faq" aria-labelledby="faq-title">
      <div className="faq-heading"><HelpCircle aria-hidden="true" /><p className="marketing-kicker">Clear answers</p><h2 id="faq-title">Questions about the platform.</h2><p>What it does, where its data comes from, and what remains your decision.</p></div>
      <div className="faq-list">
        {faqItems.map(({ question, answer }) => <details className="faq-item" key={question}><summary>{question}<ChevronDown aria-hidden="true" /></summary><p>{answer}</p></details>)}
      </div>
    </section>
  );
}

export function LandingCTA({ onSignIn, onSignUp }: AuthActions) {
  return (
    <section className="marketing-cta" aria-labelledby="cta-title">
      <div><p className="marketing-kicker">Bring the evidence into focus</p><h2 id="cta-title">A clearer way to study the market.</h2><p>Explore the platform and decide whether its research workflow fits the way you work.</p></div>
      <div className="marketing-cta-actions"><Button className="marketing-button marketing-button--primary" onClick={onSignUp}>Create an account <ArrowRight aria-hidden="true" /></Button><Button variant="outline" className="marketing-button marketing-button--secondary" onClick={onSignIn}>Sign in</Button></div>
    </section>
  );
}

export function LandingFooter({ onSignIn, onSignUp }: AuthActions) {
  return (
    <footer className="marketing-footer">
      <div className="marketing-footer-main"><a className="marketing-brand" href="#top"><span className="marketing-brand-mark"><Activity aria-hidden="true" /></span><span>Quantum <small>INTELLIGENCE</small></span></a><p>Market research and decision intelligence, built around evidence you can inspect.</p></div>
      <div className="marketing-footer-links"><div><strong>Explore</strong><a href="#overview">Platform</a><a href="#markets">Supported markets</a><a href="#research">Research workflow</a><a href="#methodology">Methodology</a></div><div><strong>Workspace</strong><button type="button" onClick={onSignIn}>Sign in</button><button type="button" onClick={onSignUp}>Create an account</button><a href="#faq">FAQs</a></div></div>
      <div className="marketing-footer-bottom"><span>© {new Date().getFullYear()} Quantum Intelligence</span><span>Research and decision support only. No live trade execution.</span></div>
    </footer>
  );
}
