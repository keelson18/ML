import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import LandingPage from './LandingPage';

describe('LandingPage', () => {
  it('presents the platform capabilities without invented results or performance claims', () => {
    const markup = renderToStaticMarkup(<LandingPage onSignIn={vi.fn()} onSignUp={vi.fn()} />);

    expect(markup).toContain('Understand the market.');
    expect(markup).toContain('Explainable decisions');
    expect(markup).toContain('Static product illustration');
    expect(markup).toContain('Cryptocurrencies');
    expect(markup).toContain('Twelve Data');
    expect(markup).toContain('Massive');
    expect(markup).toContain('No live trade execution');
    expect(markup).not.toContain('48.67%');
    expect(markup).not.toContain('win rate');
  });

  it('provides working section destinations and a keyboard-native FAQ', () => {
    const markup = renderToStaticMarkup(<LandingPage onSignIn={vi.fn()} onSignUp={vi.fn()} />);

    for (const destination of ['#overview', '#intelligence', '#markets', '#research', '#methodology']) {
      expect(markup).toContain(`href="${destination}"`);
    }
    expect(markup).toContain('<details class="faq-item">');
    expect(markup).toContain('Does the platform execute trades?');
    expect(markup).toContain('aria-controls="mobile-landing-navigation"');
    expect(markup).toContain('aria-expanded="false"');
  });
});
