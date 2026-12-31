# Quantum Intelligence — offline ML historical backtest

This runner evaluates the current three-class OHLCV ML model on a local historical CSV. It is a research tool only: it does not write to Supabase, approve/deploy a model, place orders, or contact a market-data provider.

## Supported input

- One instrument per run; repeat the command for each instrument in the Forex, Crypto, Gold, Indices, Commodities and Stocks groups.
- CSV source bars must be 1-minute OHLCV with a header identifying `timestamp,open,high,low,close` and optional `volume`.
- Input may be one MID-price file declared with `--side=mid`, or a paired BID and ASK file declared with `--side=bid-ask`. Paired files must have identical timestamps; ask OHLC values must not be below corresponding bid values. Paired inputs are converted to midpoint OHLC candles for model features.
- Output timeframe supports `1m`, `5m`, `1d`, `15m`, `30m`, `1h` and `4h`. The 15m, 30m, 1h and 4h paths use the same production MTF feature builder and required higher-timeframe inputs. For each MTF run, the same source 1m CSV is aggregated into every required higher timeframe; this guarantees one consistent source/instrument mapping. The runner requests an additional 105 calendar days of higher-timeframe warm-up from the same CSV before `--start`. The CSV should contain that earlier history; if it does not, the MTF feature builder will wait until 51 valid higher-timeframe candles are available, reducing the usable backtest window. The base series also needs its 200-candle indicator warm-up before evaluation samples begin.
- The local CSV parser requires the named market to exist in the canonical market registry and validates the declared timezone, timestamps, OHLC values and file size. The runner automatically loads base-timeframe history before `--start` for indicator warm-up (six times the nominal 200-bar duration for most intraday bars, twelve times for 4h bars to cover session-based markets, and 400 calendar days for daily bars). Those pre-start candles are used only to calculate causal features; they are excluded from training, validation and test partitions. Walk-forward boundaries are calculated over the requested evaluation window, not the warm-up history. The input CSV must contain this earlier history. The runner includes only bars that fully closed by `--end`; `--end` must coincide with a completed base-timeframe candle close. `--start` may fall between candle opens, in which case the first fully eligible candle is used. The report distinguishes loaded coverage from the requested evaluation window. Higher-timeframe warm-up series may end before the base cutoff because only already-closed higher bars are eligible.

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

All cost values are required fractions, not percentages. For example, `0.001` means 0.1%. `--minimum-move-atr` defaults to `0.1`; set it to the same `ML_LABEL_ATR_MULTIPLE` value used by production when comparing labels. Use actual venue/instrument assumptions; do not copy the illustrative command values as verified fees. The full round-trip cost is two per-side fees plus the full round-trip spread plus two per-side slippage assumptions.

### MTF example

For an MTF run, use the same 1-minute source CSV; the runner aggregates it into the base and required higher timeframes. For example, a 1h model requires 4h and 1d history:

```bash
pnpm ml:backtest:csv -- \
  --symbol=EURUSD \
  --timeframe=1h \
  --timezone=UTC \
  --start=2025-01-01T00:00:00Z \
  --end=2026-01-01T00:00:00Z \
  --file=./data/EURUSD-1m-mid.csv \
  --side=mid \
  --fee-per-side=0.00002 \
  --spread-round-trip=0.0001 \
  --slippage-per-side=0.00001
```

The CSV should include at least 105 calendar days before the requested start for higher-timeframe warm-up and enough additional history for the runner's base-timeframe warm-up (4h runs request 400 calendar days because session-based markets may produce only one 4h bar per trading day). The runner requests both windows automatically. The requested start is the beginning of the evaluation window; pre-start candles are warm-up context only and are not included in walk-forward training or scoring.

### Paired BID/ASK command

```bash
pnpm ml:backtest:csv -- \
  --symbol=EURUSD \
  --timeframe=5m \
  --timezone=UTC \
  --start=2025-01-01T00:00:00Z \
  --end=2025-06-01T00:00:00Z \
  --bid-file=./data/EURUSD-1m-bid.csv \
  --ask-file=./data/EURUSD-1m-ask.csv \
  --side=bid-ask \
  --fee-per-side=0.00002 \
  --spread-round-trip=0 \
  --slippage-per-side=0.00001
```

The spread argument is required by the CLI for consistent input validation, but paired mode overrides it to zero because spread is realized directly from the bid/ask series. The example rates are placeholders, not verified venue costs.

## Methodology

1. The CSV loader aggregates complete 1-minute bars into the requested timeframe, loads pre-start base and higher-timeframe warm-up history, and excludes any base or higher-timeframe candle whose close is after the requested cutoff. Pre-start base candles build indicators but are excluded from the evaluation samples and walk-forward partitions. It reports both loaded coverage and the requested evaluation window rather than using a forming final bar.
2. The feature builder uses the current versioned 18-feature base schema, or the production MTF schema for 15m, 30m, 1h and 4h. MTF higher-timeframe rows are selected only after their close time is no later than the base candle close. All required higher series are aggregated from the same source CSV and included in the feature-dataset fingerprint.
3. Four expanding-window walk-forward folds are built over the requested evaluation window only: the initial training window is 50%, each validation window is 10%, and each fold tests the next 10%. Pre-start warm-up candles are never training examples. The training window expands after each fold; validation/test forward-label windows are purged at their boundaries. Test windows are disjoint.
4. A new softmax model and regime/class sample weights are fitted from that fold's training partition only.
5. Temperature calibration is fitted on that fold's validation predictions only. Its test partition is never used to tune the model.
6. Each fold compares ML predictions against a majority-class baseline learned only from that fold's training labels and a previous-candle momentum baseline. Aggregate out-of-sample metrics combine the disjoint fold test windows.
7. The trade simulator takes BUY/SELL signals only, holds each position for the fixed five-candle prediction horizon, ignores new signals while a position is open, compounds sequential trade returns, and deducts round-trip costs on every trade.
8. It reports fold-level and combined held-out results, including performance grouped by entry-time regime.

## Interpretation and limitations

- A positive test return on one CSV is not proof of a durable edge. Repeat on multiple non-overlapping periods and instruments, then use walk-forward/forward-paper evidence before considering approval.
- The simulator makes the signal available after its feature candle closes, enters at the next candle open, and exits at the close of the five-candle horizon candle. With MID input it applies configured round-trip spread, fees and slippage. With paired BID/ASK input, BUY trades enter at ASK and exit at BID; SELL trades enter at BID and exit at ASK. In that mode, the configured spread rate is forced to zero so measured spread is not double-counted; fees and slippage remain explicit. The simulator does not model intrabar stop/limit fills, gaps within a candle, partial fills, financing/swap, borrow costs, market impact, latency, or portfolio-level correlated exposure.
- Paired quotes are OHLC-bar approximations, not tick-level quotes. The feature series midpoint is calculated by averaging corresponding bid/ask OHLC fields; exact intrabar midpoint highs/lows cannot be reconstructed from separate OHLC bars without synchronized quote data. Intrabar quote ordering, bid/ask-specific liquidity, and quote changes inside a bar are unavailable; do not interpret this as tick-accurate execution.
- The baseline comparison uses classification accuracy evidence; the report also includes cost-adjusted returns for each benchmark, but it does not yet backtest the existing deterministic strategy engine.
- MTF backtests use the production shared MTF feature builder, but still train a fresh research softmax model locally; they do not load the active database model artifact or prove that a deployed model has the same weights. No experimental model or report is written to Supabase.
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

- Each row must use an active symbol from the canonical market registry and either its own MID CSV (`file`, `side: mid`) or paired BID/ASK CSVs (`bidFile`, `askFile`, `side: bid-ask`).
- CSV paths are resolved relative to the manifest file, not the project root.
- Costs are explicit fractions per instrument; the runner does not infer or invent them.
- Duplicate symbol/timeframe pairs are rejected.
- Each instrument runs independently. A failed dataset is reported without hiding successful runs.
- The summary reports which of Forex, Crypto, Gold, Indices, Commodities and Stocks have successful test results, and which groups are still missing.
- The batch runner now supports the production MTF feature contract for 15m, 30m, 1h and 4h. It still does not load persisted active model weights or calculate the deterministic strategy engine's historical signals. A paired-quote manifest entry uses `bidFile` and `askFile` instead of `file`, with `side: bid-ask`.
