import { useEffect, useState } from 'react';
import { Activity, ArrowRight, Menu, Moon, Sun, X } from 'lucide-react';
import { Button } from '../ui';

interface Props {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onSignIn: () => void;
  onSignUp: () => void;
}

const LINKS = [
  { href: '#overview', label: 'Platform' },
  { href: '#intelligence', label: 'Intelligence' },
  { href: '#markets', label: 'Markets' },
  { href: '#research', label: 'Research' },
  { href: '#methodology', label: 'Methodology' },
];

export function LandingNavbar({ theme, onToggleTheme, onSignIn, onSignUp }: Props) {
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const closeMenu = () => setMobileOpen(false);

  return (
    <header className="marketing-header">
      <div className="marketing-nav">
        <a className="marketing-brand" href="#top" aria-label="Quantum Intelligence home" onClick={closeMenu}>
          <span className="marketing-brand-mark"><Activity aria-hidden="true" /></span>
          <span>Quantum <small>INTELLIGENCE</small></span>
        </a>
        <nav className="marketing-desktop-links" aria-label="Main navigation">
          {LINKS.map((link) => <a href={link.href} key={link.href}>{link.label}</a>)}
        </nav>
        <div className="marketing-nav-actions">
          <Button variant="ghost" size="icon" className="marketing-theme-toggle" onClick={onToggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}>
            {theme === 'dark' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          </Button>
          <Button variant="ghost" className="marketing-sign-in" onClick={onSignIn}>Sign in</Button>
          <Button className="marketing-button marketing-button--nav" onClick={onSignUp}>Get started <ArrowRight aria-hidden="true" /></Button>
          <Button variant="outline" size="icon" className="marketing-menu-toggle" aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'} aria-expanded={mobileOpen} aria-controls="mobile-landing-navigation" onClick={() => setMobileOpen((open) => !open)}>
            {mobileOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
          </Button>
        </div>
      </div>
      {mobileOpen && (
        <nav id="mobile-landing-navigation" className="marketing-mobile-menu" aria-label="Mobile navigation">
          {LINKS.map((link) => <a href={link.href} key={link.href} onClick={closeMenu}>{link.label}<ArrowRight aria-hidden="true" /></a>)}
          <div className="marketing-mobile-auth">
            <Button variant="outline" onClick={() => { closeMenu(); onSignIn(); }}>Sign in</Button>
            <Button className="marketing-button" onClick={() => { closeMenu(); onSignUp(); }}>Get started <ArrowRight aria-hidden="true" /></Button>
          </div>
        </nav>
      )}
    </header>
  );
}
