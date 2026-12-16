# Quantum Intelligence

> An AI-assisted paper-trading intelligence platform. Built with React, TypeScript, and Supabase.

**Status:** Research and paper-trading prototype. No real-money execution is available; provider access and migrations must be verified in each environment before use.

---

## What exists today

- **React + Vite + TypeScript frontend** with Tailwind CSS and Lightweight Charts
- **Supabase backend** — Auth, PostgreSQL with RLS, Edge Functions
- **Market data** through the backend provider layer (Massive and Twelve Data); browser updates poll the API and provider availability remains unverified until probed.
- **Technical indicators** — SMA, EMA, RSI, MACD, ATR, Bollinger Bands, plus additional indicators (ADX, CCI, Ichimoku, Stochastic, Volume Profile, etc.)
- **Pattern recognition** — Candlestick and chart-pattern detection
- **Market structure engine** — HH/HL/LH/LL, BOS, CHoCH
- **Smart Money Concepts** — Order blocks, FVGs, liquidity sweeps
- **8 trading strategies** with signal combination
- **Paper trading** — position tracking and simulated execution
- **Backtesting** — walk-forward and Monte Carlo scaffolding
- **ML prediction edge function** — logistic regression classifier trained per `(symbol, timeframe)` on engineered OHLCV features
- **Kinetic Coach** — Gemini-powered trading assistant
- **Explainable trade cards** — reasoning breakdown per signal
- **Multi-timeframe analysis** — 1m through 1M
- **Role-based access** — User / Admin with CMS content management and manual event blackouts
- **AI Learning review** — Admin-only research registry and evidence-linked backlog. Questions are manually curated, priorities are human-assigned, and all creation/status changes are audited; no automatic strategy promotion occurs.

## Architecture

```text
React UI → authenticated Fastify API → market/provider services + paper-trading state
                                      ↘ Supabase PostgreSQL (RLS) / Edge Functions

Trader Desk paper workflow:
Planner → Executor → Manager → Reviewer
  creates    gates       manages   records research evidence
  plan       entries     exits
```

Provider keys stay server-side. Trader decisions use market and risk data only; news and sentiment are not signal inputs. See `docs/RESEARCH.md` and `docs/VERIFICATION.md` for evidence and limitations.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 18, TypeScript, Vite, Tailwind CSS, Lightweight Charts, Lucide React |
| Backend API | Fastify (Node.js/TypeScript) |
| Edge Functions | Deno / TypeScript (Supabase) |
| Database | Supabase PostgreSQL with RLS |
| Auth | Supabase Auth (JWT) |
| Market data | Massive / Twelve Data through Fastify; browser polling |
| ML Baseline | Custom logistic regression (Deno edge function) |
| Testing | Vitest |

---

## Getting Started

### Prerequisites

- Node.js 20.19+
- A Supabase project (free tier works)
- Massive and/or Twelve Data API keys for registry-assigned instruments; verify each configured market with the admin probe before relying on it
- Optional Google Gemini API key for Kinetic Coach

### 1. Clone & install

```bash
git clone https://github.com/keelson18/ML.git
cd ML
npm install
```

### 2. Environment variables

```bash
cp .env.example .env
```

Fill in `.env`:

| Variable | Source |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase Project Settings → API |
| `VITE_SUPABASE_ANON_KEY` | Supabase Project Settings → API |
| `SUPABASE_SECRET_KEY` | Supabase Project Settings → API Keys (preferred, server-only) |
| `SUPABASE_SERVICE_ROLE_KEY` | Legacy service-role JWT fallback (server-only) |
| `MASSIVE_API_KEY` | Market-data provider account (server-only) |
| `TWELVEDATA_API_KEY` | Optional market-data provider account (server-only) |
| `ML_SERVICE_API_KEY` | Generate a random secret of at least 32 characters and configure the same value on the backend and the `ml-predict` Edge Function |
| `GEMINI_API_KEY` | Google AI Studio (server-only) |
| `CORS_ORIGIN` | `http://localhost:5173` for local dev |
| `VITE_BACKEND_URL` | `http://localhost:8787` for local backend |
| `TREND_STRATEGY_MIN_STRENGTH` | Optional server setting: `weak` (default) or `moderate` minimum trend strength for informational trend/momentum eligibility |

For the local Supabase Edge Function runtime, set `BACKEND_URL` to a URL reachable from its container (for example `http://host.docker.internal:8787` on Docker Desktop) and set `ML_FUNCTION_ENV=development`. Hosted Edge Functions require `BACKEND_URL` to be an HTTPS URL; configure `BACKEND_URL`, `ML_FUNCTION_ENV=production`, and `ML_SERVICE_API_KEY` as server-side function secrets. Set the same `ML_SERVICE_API_KEY` on the backend: it protects the internal ML market-data route used for maintenance retraining, so retraining does not need a long-lived user access token. ML prediction and the optional `decision-analyze` compatibility proxy use this backend; decision requests are revalidated and analyzed by Fastify, never by browser-supplied candle data. If `BACKEND_URL` is missing, Edge requests return a generic 503 rather than inventing a local analysis. Set `CORS_ORIGIN` on the Edge Function to the frontend origin(s), comma-separated. Local development mode permits localhost preview ports; production only echoes origins explicitly listed in `CORS_ORIGIN`.

Trader Desk and event-risk parameters are server-side and validated from `.env.example`. Provider symbols are unverified until the backend probe succeeds. Manual blackout windows block entries when configured and position management remains independent of entry holds.

The initial Trader Desk planner is available through the authenticated `POST /api/v1/trader/plans/refresh` route; plans are read from `GET /api/v1/trader/plans`. Apply the new Trader Desk migrations before using these endpoints. Planner refreshes analyze the configured crypto universe with closed 1d/4h/trigger timeframe data, preserve the configured watchlist cap, and default to no plan when evidence is incomplete or conflicting. Authenticated users can read their plans, plan events, paper orders, journal entries, and daily reviews from `/api/v1/trader/*`. Paper sizing is based on stop distance and marked account equity, with cash, gross exposure, and per-symbol exposure caps from configuration. Immediate BUY/SELL execution is disabled while the persisted trigger workflow is built out. Crypto session filtering is off (24/7). Non-crypto paper entries require explicit exchange calendars in `MARKET_SESSION_CALENDAR_JSON`; missing calendars, holidays, closed periods, and configured opening/closing auction windows are blocked. See `docs/RESEARCH.md` for sample-size, calibration, baselines, and paper-result limitations.

### 3. Database setup

Apply migrations with the Supabase CLI and compare the resulting migration history to the repository before using the app. If applying through SQL Editor, record the applied migration IDs separately. Do not remove duplicate-looking SQL files until the owner supplies the production-applied migration list; see `docs/MIGRATIONS.md`.

### 4. Start the app

```bash
npm run dev
```

`npm run dev`, `npm run dev:web`, and `npm run vite:only` use the readiness-aware launcher. It reuses a healthy local API or starts Fastify on the configured API port (default 8787), waits for the Quantum API `/health` response, and then starts Vite on port 5173. For split processes, start `npm run backend:dev` first; `npm run vite:only` detects and reuses that API. A configured remote `VITE_BACKEND_URL` is health-checked and used without starting a local API.

### 6. Deploy edge functions (optional)

If using Supabase CLI:

```bash
supabase functions deploy ml-predict
supabase functions deploy kinetic-coach
supabase functions deploy decision-analyze
```

---

## Available Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Fastify backend and Vite frontend |
| `npm run dev:web` | Start Fastify backend and Vite frontend |
| `npm run vite:only` | Start Vite after reusing or starting a healthy backend |
| `npm run backend:dev` | Start backend dev server (watch mode) |
| `npm run backend` | Start backend once |
| `npm run backend:typecheck` | Type-check backend only |
| `npm run build` | Production build (frontend) |
| `npm run lint` | ESLint |
| `npm run typecheck` | TypeScript check (frontend) |
| `npm run test` | Run Vitest suite |
| `npm run check:env` | Fail when an application environment read is missing from `.env.example` |
| `npm run preview` | Preview production build |

## Troubleshooting

- **“Market data unavailable”** — Confirm `npm run dev` started both Fastify and Vite and that the API `/health` endpoint is reachable on `AUTONOMY_PORT` (default 8787). Check that `VITE_BACKEND_URL` or `AUTONOMY_PROXY_TARGET` matches that port, then inspect the API process for startup configuration errors naming `MASSIVE_API_KEY`, `MARKET_SESSION_CALENDAR_JSON`, or another invalid variable.
- **Provider returns 429 / market remains unverified** — Provider limits and keys are environment-specific. Wait for the provider reset, verify the key server-side, and use Admin → Market Availability → Probe markets. Do not treat registry presence as verified access.
- **Auth settings or new routes unavailable** — Confirm the required Supabase migrations were applied and compare their IDs with Supabase migration history. Do not rerun or remove duplicate migrations blindly; see `docs/MIGRATIONS.md`.
- **Edge Function ML request unavailable** — Set `BACKEND_URL` to an address reachable from the Edge Function runtime and set `ML_FUNCTION_ENV` to `development` or `production` as appropriate. Production requires HTTPS.
- **Missing Supabase configuration** — Confirm `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are set in the frontend environment; keep provider and service-role keys server-only.

---

## Roadmap

### ✅ Completed

- Frontend foundation (React + Vite + Tailwind)
- Supabase auth + database + RLS
- Backend market provider layer (Massive and Twelve Data; availability must be probed)
- Core technical indicators
- 8 strategy implementations
- Basic ML prediction (logistic regression edge function)
- Backend-polled market data (provider availability is not guaranteed)
- AI Coach (Gemini integration)
- Paper trading positions
- Backtest scaffolding

### 🚧 In Progress / Next Up

- [ ] Backend API stabilization (controllers → services → repositories)
- [ ] Per-market, per-timeframe ML model persistence
- [ ] Honest backtest validation (fees, slippage, walk-forward, buy-and-hold baseline)
- [ ] Test coverage for core engines and backtester
- [ ] Rate limiting on edge functions
- [x] GitHub Actions CI (environment check, typechecks, lint, tests, build, non-blocking dependency audit)

### 📋 Planned (not yet started)

- [ ] Configure and validate production market/news/calendar providers; current live availability is not verified
- [ ] Multi-market data (Forex via Twelve Data, stocks)
- [ ] Advanced ML models (XGBoost / LightGBM baseline)
- [ ] Reinforcement learning experiments
- [ ] Full explainable-AI trade cards
- [ ] Docker containerization
- [ ] Production monitoring & alerting

---

## Honest Notes

- The current ML model is a **baseline logistic regression** trained on 14 engineered features. It is intentionally simple and serves as a starting point, not a production-grade predictor.
- A successful build or unit test does not establish provider availability, deployed migration state, account-security policy, or live end-to-end operation. Check `docs/VERIFICATION.md` for the current evidence status.
- **No trading execution.** The product generates informational analysis and signals. It does not simulate an account or create orders, positions, or fills. Historical paper records remain available for retention and audit, while the retired paper/trader API routes return `410 Gone`.

### Autonomous market intelligence

The backend can monitor adapter-supported, probe-verified instruments on fresh closed candles, persist auditable analysis runs and signals, and evaluate later closed-candle outcomes. Configure `MARKET_INTELLIGENCE_ENABLED`, `MARKET_INTELLIGENCE_CONCURRENCY`, `MARKET_INTELLIGENCE_POLL_MS`, and `MARKET_INTELLIGENCE_TIMEFRAMES` in the backend environment. Worker startup requires the intelligence schema migration and valid provider configuration. See [docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md) and [docs/VERIFICATION.md](docs/VERIFICATION.md).

The authenticated `POST /api/v1/decisions/analyze` request accepts the chart `candles` series and optional `candlesByTimeframe` arrays keyed by `1h`, `4h`, and `1d`. The decision trace reports `aggregateDirection`, `higherTimeframe`, `chartRead`, and the shared minimum-confidence/minimum-risk-reward/candle-closure assumptions; `chartRead` summarizes directional bias, structure location, and the suggested setup for informative `NO_TRADE` results. The dashboard defaults to `4h`. `TREND_STRATEGY_MIN_STRENGTH` defaults to `weak` and accepts `moderate` to tighten trend/momentum eligibility. Decisions remain informational; the API does not execute trades.

---

## License

MIT
