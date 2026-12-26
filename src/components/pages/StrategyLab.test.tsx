import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import StrategyLab from './StrategyLab';

describe('StrategyLab market-data verification gate', () => {
  it('withholds strategy triggers and pattern evidence when market data is unverified', () => {
    const html = renderToStaticMarkup(
      <StrategyLab signals={[]} candles={[]} timeframe="4h" dataVerified={false} />,
    );

    expect(html).toContain('Analysis paused. Current rule triggers and pattern evidence are hidden');
    expect(html).toContain('Rule evaluation is withheld until the market feed is verified.');
    expect(html).toContain('Pattern evidence is hidden while market data is unverified.');
    expect(html).not.toContain('strategy detector(s) failed');
    expect(html).not.toContain('>BUY<');
    expect(html).not.toContain('>SELL<');
  });
});
