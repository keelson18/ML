import { useRef } from 'react';
import { Activity, ArrowDown, ArrowRight, BrainCircuit, ShieldCheck, Waypoints } from 'lucide-react';
import { Button } from '../ui';
import { WaveMesh } from '../ui/wave-mesh';
import { InteractiveDotGrid } from './InteractiveDotGrid';

interface Props {
  onSignIn: () => void;
  onSignUp: () => void;
}

function ProductPreview() {
  return (
    <div className="product-preview-wrap" aria-label="Illustrative overview of platform workspaces">
      <div className="product-preview">
        <div className="product-preview-topbar">
          <div className="product-preview-brand"><span><img src="/logo.png" alt="" /></span><b>Quantum <small>INTELLIGENCE</small></b></div>
          <div className="product-preview-context"><span className="product-preview-indicator" />Workspace overview</div>
          <span className="product-preview-view-label">PRODUCT MAP</span>
        </div>
        <div className="product-preview-body">
          <aside className="product-preview-rail" aria-hidden="true">
            <span className="is-active"><Activity /></span><span><Waypoints /></span><span><BrainCircuit /></span><span><ShieldCheck /></span>
          </aside>
          <div className="product-preview-content">
            <div className="product-preview-heading"><div><span>MARKET INTELLIGENCE</span><h2>Evidence, in context.</h2></div><span className="product-preview-chip">Interface overview</span></div>
            <div className="product-preview-map" role="img" aria-label="Static illustration showing relationships between market structure, context, and evidence">
              <div className="preview-map-grid" aria-hidden="true" />
              <svg aria-hidden="true" viewBox="0 0 620 190" preserveAspectRatio="none">
                <path className="preview-map-link preview-map-link--warm" d="M74 92 171 54 269 93 362 48 463 85 550 53M171 54 185 143 269 93 326 145 362 48 446 143 463 85 550 53" />
                <path className="preview-map-link" d="M74 92 128 151 185 143 269 93 326 145 446 143 550 53" />
                <circle cx="74" cy="92" r="4" /><circle cx="128" cy="151" r="3" /><circle cx="171" cy="54" r="4" /><circle cx="185" cy="143" r="3" /><circle cx="269" cy="93" r="5" /><circle cx="326" cy="145" r="3" /><circle cx="362" cy="48" r="4" /><circle cx="446" cy="143" r="3" /><circle cx="463" cy="85" r="5" /><circle cx="550" cy="53" r="4" />
              </svg>
              <div className="preview-map-caption"><span>Structure</span><span>Context</span><span>Evidence links</span></div>
            </div>
            <div className="product-preview-panels">
              <div><span>MARKET STRUCTURE</span><strong>Price action context</strong><small>Reviewed across selected timeframes</small></div>
              <div><span>DECISION EVIDENCE</span><strong>Signals with reasoning</strong><small>Confidence, conditions and uncertainty</small></div>
              <div><span>RISK CONTEXT</span><strong>Constraints stay visible</strong><small>Analysis does not place trades</small></div>
            </div>
          </div>
        </div>
      </div>
      <aside className="marketing-floating-card" aria-label="Research workspace features">
        <span className="marketing-floating-card-icon"><Waypoints aria-hidden="true" /></span>
        <span className="marketing-floating-card-copy"><strong>Research workspace</strong><small>Structure · Context · Evidence</small></span>
      </aside>
      <p className="product-preview-disclosure"><ShieldCheck aria-hidden="true" /> Static product illustration. No live market data or performance figures are shown.</p>
    </div>
  );
}

export function LandingHero({ onSignIn, onSignUp }: Props) {
  const heroRef = useRef<HTMLElement>(null);
  return (
    <section ref={heroRef} className="marketing-hero" id="top" aria-labelledby="hero-title">
      <InteractiveDotGrid targetRef={heroRef} className="marketing-dot-grid" />
      <WaveMesh className="marketing-wave" crests />
      <div className="marketing-hero-inner">
        <div className="marketing-hero-copy">
          <p className="marketing-eyebrow"><span /> MARKET RESEARCH &amp; DECISION INTELLIGENCE</p>
          <h1 id="hero-title">Understand the market.<br /><em>See the evidence.</em></h1>
          <p className="marketing-hero-lede">Explore market structure, trend and regime context, strategy evidence, and AI-assisted research in one explainable workspace.</p>
          <div className="marketing-hero-actions">
            <Button className="marketing-button marketing-button--primary" onClick={onSignUp}>Get started <ArrowRight aria-hidden="true" /></Button>
            <Button variant="outline" className="marketing-button marketing-button--secondary" asChild><a href="#overview">Explore the platform <ArrowDown aria-hidden="true" /></a></Button>
          </div>
          <div className="marketing-trust-row" aria-label="Platform principles">
            <span><Waypoints aria-hidden="true" /> Context over isolated indicators</span>
            <span><BrainCircuit aria-hidden="true" /> Explainable analysis</span>
            <span><ShieldCheck aria-hidden="true" /> Research only, no execution</span>
          </div>
          <button type="button" className="marketing-quiet-login" onClick={onSignIn}>Already have an account? <span>Sign in <ArrowRight aria-hidden="true" /></span></button>
        </div>
        <ProductPreview />
      </div>
      <div className="marketing-hero-bottomline"><span>Observe with care.</span><span>Analyze with context.</span><span>Validate with evidence.</span></div>
    </section>
  );
}
