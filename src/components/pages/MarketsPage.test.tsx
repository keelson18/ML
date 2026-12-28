import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import MarketsPage from './MarketsPage';

describe('MarketsPage opportunity scanner', () => {
  it('keeps the cross-market opportunity scanner separate from the instrument quote list', () => {
    const markup = renderToStaticMarkup(<MarketsPage />);

    expect(markup).toContain('Opportunity scanner');
    expect(markup).toContain('Recent setups detected across all supported markets');
    expect(markup).toContain('No current opportunities have been detected');
    expect(markup).toContain('Crypto');
    expect(markup).toContain('Forex');
    expect(markup).toContain('Latest close');
    expect(markup).toContain('will not invent setups just to fill this list');
  });
});
