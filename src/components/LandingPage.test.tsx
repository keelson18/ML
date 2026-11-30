import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import LandingPage from './LandingPage';

describe('LandingPage', () => {
  it('explains the informational signal-research workflow', () => {
    const markup = renderToStaticMarkup(<LandingPage onSignIn={vi.fn()} onSignUp={vi.fn()} />);

    expect(markup).toContain('CRYPTO &amp; COMMODITY MARKET RESEARCH');
    expect(markup).toContain('does not simulate or execute trades');
    expect(markup).toContain('No simulated or live execution');
    expect(markup).toContain('A clear review process');
    expect(markup).toContain('Evaluate outcomes');
    expect(markup).not.toContain('Illustrative preview');
  });
});
