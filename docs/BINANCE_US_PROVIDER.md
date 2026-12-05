# Binance.US market data

Binance.US is registered as a crypto-only adapter. The exact `BTCUSD` listing was checked against the live `GET /api/v3/exchangeInfo?symbol=BTCUSD` response on 2026-12-05: `status=TRADING`, `quoteAsset=USD`, and Spot trading enabled. Runtime eligibility is checked again from cached exchange metadata; it is not inferred from the configured symbol name.

The adapter caches exchange metadata for five minutes and dynamically exposes actively trading Spot symbols whose quote asset is exactly `USD`. It uses REST klines for historical bars, keeps exchange decimal strings intact in ticker responses, and uses the documented Binance.US kline WebSocket stream for forming and closed bar updates. Closed events use the provider's `k.x` flag and are deduplicated per symbol/timeframe/open time. Metadata and kline timestamps normalize to Unix seconds for the shared candle model.

REST and stream URLs can be set with `BINANCE_US_REST_URL` and `BINANCE_US_STREAM_URL`; defaults are `https://api.binance.us` and `wss://stream.binance.us:9443`. The authenticated stream gateway runs Binance.US subscriptions independently of `LIVE_FEED_ENABLED`; that setting only controls credentialed Twelve Data streaming. Administrator diagnostics are available at `/api/v1/admin/market/providers`; discovery and ticker endpoints require authentication.

The exchange adapter covers the platform's timeframes `1m`, `3m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`, `1w`, and `1M`. The platform does not expose Binance.US-supported `2h`, `6h`, `8h`, `12h`, or `3d` intervals. Dynamic exchange markets can be selected in the dashboard after the authenticated exchange discovery request succeeds. Existing forex, commodities, indices, and stock adapters remain routed through their configured providers.

No exchange orders or synthetic candles are implemented. A disconnect leaves chart history in place and reports live transport degradation through the existing stream status. Provider availability remains dependent on Binance.US listing and network status.
