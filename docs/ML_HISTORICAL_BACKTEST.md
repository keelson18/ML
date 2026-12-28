# Quantum Intelligence — offline ML historical backtest

This runner evaluates the current three-class OHLCV ML model on a local historical CSV. It is a research tool only: it does not write to Supabase, approve/deploy a model, place orders, or contact a market-data provider.

## Supported input

- One instrument per run; repeat the command for each instrument in the Forex, Crypto, Gold, Indices, Commodities and Stocks groups.
- CSV source bars must be 1-minute OHLCV with a header identifying `timestamp,open,high,low,close` and optional `volume`.
- The file must contain MID prices and be declared explicitly with `--side=mid`.
- Output timeframe is limited to `1m`, `5m`, or `1d` because this runner currently uses the base 18-feature contract. It intentionally does not claim to test the higher-timeframe MTF models used by 15m, 30m, 1h and 4h.
- The local CSV parser requires the named market to exist in the canonical market registry and validates the declared timezone, timestamps, OHLC values, coverage and file size.

## Example

```bash
pnpm ml:backtest:csv -- \
  --symbol=BTCUSD \
  --timeframe=5m \
  --timezone=UTC \
  --start=2025-01-01T00:00:00Z \
  --end=2026-01-01T00:00:00Z \
  --file=./data/BTCUSD-1m-mid.csv \
  --side=mid \
  --fee-per-side=0.0005 \
  --spread-round-trip=0.001 \
  --slippage-per-side=0.0005
```

All cost values are required fractions, not percentages. For example, `0.001` means 0.1%. Use actual venue/instrument assumptions; do not copy the illustrative command values as verified fees. The full round-trip cost is two per-side fees plus the full round-trip spread plus two per-side slippage assumptions.

## Methodology

1. The CSV loader aggregates complete 1-minute bars into the requested timeframe and rejects partial date coverage.
2. The feature builder uses the current versioned 18-feature base schema. Features at each sample use only current and previous candles.
3. Four expanding-window walk-forward folds are built: the initial training window is 50% of history, each validation window is 10%, and each fold tests the next 10%. The training window expands after each fold; validation/test forward-label windows are purged at their boundaries. Test windows are disjoint.
4. A new softmax model and regime/class sample weights are fitted from that fold's training partition only.
5. Temperature calibration is fitted on that fold's validation predictions only. Its test partition is never used to tune the model.
6. Each fold compares ML predictions against a majority-class baseline learned only from that fold's training labels and a previous-candle momentum baseline. Aggregate out-of-sample metrics combine the disjoint fold test windows.
7. The trade simulator takes BUY/SELL signals only, holds each position for the fixed five-candle prediction horizon, ignores new signals while a position is open, compounds sequential trade returns, and deducts round-trip costs on every trade.
8. It reports fold-level and combined held-out results, including performance grouped by entry-time regime.

## Interpretation and limitations

- A positive test return on one CSV is not proof of a durable edge. Repeat on multiple non-overlapping periods and instruments, then use walk-forward/forward-paper evidence before considering approval.
- The simulator makes the signal available after its feature candle closes, enters at the next candle open, and exits at the close of the five-candle horizon candle. It applies configured round-trip costs to that mid-price return. It does not yet use paired bid/ask execution prices and does not model intrabar stop/limit fills, gaps within a candle, partial fills, financing/swap, borrow costs, market impact, latency, or portfolio-level correlated exposure.
- It currently uses a single MID-price CSV plus explicit cost assumptions. Paired bid/ask execution simulation is not yet implemented in this runner.
- The baseline comparison uses classification accuracy evidence; the report also includes cost-adjusted returns for each benchmark, but it does not yet backtest the existing deterministic strategy engine.
- This is the base-feature model only. MTF model backtesting and a multi-instrument manifest runner remain future work.
- The report always sets `promotionEligible: false`. This research runner cannot approve or deploy models.


## Multi-instrument manifest

To evaluate multiple instruments in one run, create a JSON file such as `./research/backtest-manifest.json`:

```json
{
  "runs": [
    {
      "symbol": "BTCUSD",
      "timeframe": "5m",
      "timezone": "UTC",
      "start": "2025-01-01T00:00:00Z",
      "end": "2026-01-01T00:00:00Z",
      "file": "../data/BTCUSD-1m-mid.csv",
      "side": "mid",
      "feeRatePerSide": 0.0005,
      "spreadRateRoundTrip": 0.001,
      "slippageRatePerSide": 0.0005
    }
  ]
}
```

Run it with:

```bash
pnpm ml:backtest:manifest --manifest=./research/backtest-manifest.json
```

- Each row must use an active symbol from the canonical market registry and its own local CSV file.
- CSV paths are resolved relative to the manifest file, not the project root.
- Costs are explicit fractions per instrument; the runner does not infer or invent them.
- Duplicate symbol/timeframe pairs are rejected.
- Each instrument runs independently. A failed dataset is reported without hiding successful runs.
- The summary reports which of Forex, Crypto, Gold, Indices, Commodities and Stocks have successful test results, and which groups are still missing.
- This batch runner still uses the base 18-feature model contract and MID-price input. It does not yet test the production higher-timeframe MTF model or calculate the deterministic strategy engine's historical signals.
