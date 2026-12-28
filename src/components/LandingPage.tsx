import { useTheme } from '../context/ThemeContext';
import { LandingNavbar } from './landing/LandingNavbar';
import { LandingHero } from './landing/LandingHero';
import { CapabilitySection, IntelligenceWorkflow, LandingCTA, LandingFAQ, LandingFooter, PlatformDifferentiators, SupportedMarkets } from './landing/LandingSections';
import './landing/landing.css';

interface Props {
  onSignIn: () => void;
  onSignUp: () => void;
}

export default function LandingPage({ onSignIn, onSignUp }: Props) {
  const { theme, toggle } = useTheme();

  return (
    <main className="marketing-page" data-theme={theme}>
      <a className="marketing-skip-link" href="#main-content">Skip to content</a>
      <LandingNavbar theme={theme} onToggleTheme={toggle} onSignIn={onSignIn} onSignUp={onSignUp} />
      <div id="main-content">
        <LandingHero onSignIn={onSignIn} onSignUp={onSignUp} />
        <CapabilitySection />
        <IntelligenceWorkflow />
        <SupportedMarkets />
        <PlatformDifferentiators />
        <LandingFAQ />
        <LandingCTA onSignIn={onSignIn} onSignUp={onSignUp} />
      </div>
      <LandingFooter onSignIn={onSignIn} onSignUp={onSignUp} />
    </main>
  );
}
