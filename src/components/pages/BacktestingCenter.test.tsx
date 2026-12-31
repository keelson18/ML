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
    expect(markup).toContain('Matching 15m preview is unavailable');
  });
  it('shows a clearly labelled chart preview when dashboard candles match the selected 15m instrument', () => {
    const candles = [
      { time: 900, open: 100, high: 103, low: 99, close: 102, volume: 10 },
      { time: 1800, open: 102, high: 104, low: 101, close: 103, volume: 12 },
    ];
    const markup = renderToStaticMarkup(<BacktestingCenter candles={candles} timeframe="15m" symbol="BTCUSD" theme="dark"
      marketLoading={false} marketError={null} onRetryMarketData={() => undefined} />);
    expect(markup).toContain('Dashboard preview · not replay data');
    expect(markup).toContain('Price chart with 2 bars');
  });

});
