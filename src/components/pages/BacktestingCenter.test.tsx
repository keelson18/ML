// Server workflow smoke tests exercise the accessible tabs without reaching backend auth in SSR.
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import BacktestingCenter from './BacktestingCenter';

function renderPage() {
  return renderToStaticMarkup(<BacktestingCenter candles={[]} timeframe="1h" symbol="BTCUSD" theme="dark"
    marketLoading={false} marketError={null} onRetryMarketData={() => undefined} />);
}

describe('BacktestingCenter', () => {
  // The tester has its own market/date controls and honest fixed engine capabilities.
  it('renders the settings and inputs workflow around the server replay', () => {
    const markup = renderPage();
    expect(markup).toContain('Backtesting Centre');
    for (const tab of ['Settings', 'Inputs', 'Results', 'Graph', 'Trades', 'Journal', 'Robustness', 'Saved Runs']) expect(markup).toContain(tab);
    expect(markup).not.toMatch(/>(Optimization|Replay|Compare)<\/button>/);
    expect(markup).toContain('Initial deposit');
    expect(markup).toContain('Configured server provider');
    expect(markup).toContain('15m OHLC');
    expect(markup).toContain('1m OHLC bars monitor fills and exits');
    expect(markup).toContain('current 1m VWAP');
    expect(markup).toContain('Run backtest');
    expect(markup).not.toContain('Save configuration');
  });

  // Dashboard candle errors do not leak into this independent, date-ranged backtest workflow.
  it('does not bind settings to the Dashboard candle selection', () => {
    const markup = renderToStaticMarkup(<BacktestingCenter candles={[]} timeframe="1h" symbol="BTCUSD" theme="dark"
      marketLoading={false} marketError="Dashboard feed unavailable." onRetryMarketData={() => undefined} />);
    expect(markup).not.toContain('Dashboard feed unavailable.');
    expect(markup).toContain('Historical chart appears after a completed replay');
  });
});
