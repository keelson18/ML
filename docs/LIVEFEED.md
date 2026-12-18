# Live Feed

The authenticated server gateway streams eligible Binance.US USD Spot kline updates for crypto and maintains those subscriptions independently of `LIVE_FEED_ENABLED`. The flag controls the optional credentialed Twelve Data WebSocket feed for its configured non-crypto markets. REST candle polling remains active as a history and reconnect fallback; it does not synthesize candles.

Streamed prices are display-only. Trading decisions use closed candles from the REST path; forming stream candles never enter signals, decisions, or backtests.

## Twelve Data feed

- The adapter validates provider messages, tracks heartbeat and connection health, reconnects with jittered backoff, and resubscribes after reconnect.
- The configured symbol limit is eight. The provider's current plan and trial-symbol eligibility must be checked against the account before relying on live coverage.
- The generic authenticated stream gateway issues tickets, checks browser Origin, applies per-user connection/subscription limits, and shares the feed across clients.
- A symbol without live coverage falls back to polling. This includes crypto pairs not included in the configured Twelve Data trial symbols.
- Streamed ticks do not include candle volume, so the UI uses zero for forming-bar volume; no volume chart is drawn for it.

## REST and freshness

- Massive and Twelve Data supply REST candles through the server-side provider adapters. Credentials remain server-side.
- Provider 429 handling and bounded application request protection remain in the REST path. Application safeguards do not describe or remove provider-side plan limits.
- Streaming does not prove freshness. The server monitors feed health, and paper entries remain blocked when required closed-candle data is stale.
- After feed recovery, REST polling remains active and supplies closed candles; the stream is not a historical gap-repair source.
- Browser polling falls back every 30 seconds while streaming is unavailable. With a genuinely connected stream, polling becomes a five-minute reconciliation only.
- Candle responses identify `marketDataMode`, `marketDataStatus`, source timestamps and provider/dataset provenance.

## Verification status

- Unit tests exercise the feed adapter with fake sockets. A live connection against configured credentials has not been recorded in this repository.
- Provider terms for display, redistribution, and commercial use must be reviewed before opening the app to other users.
