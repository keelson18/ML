# Original BacktestJS UI integration assessment

Assessment date: 2026-11-27

## Scope and repositories

This assessment distinguishes the original repository specified by the integration procedure, [`andrewbaronick/BacktestJS`](https://github.com/andrewbaronick/BacktestJS), from the newer [`backtestjs/framework`](https://github.com/backtestjs/framework) package currently listed in `backend/package.json`. The original repository is Apache-2.0 licensed. Its README calls it a CLI tool and documents `npm start`; the package provides a `backtestjs` binary and starts `src/main.ts` with `ts-node`.

The original repository has no React/Vue/Svelte application, frontend build, browser router, or component exports. `src/main.ts` renders the main flow using Inquirer prompts. The historical-data, strategy, and saved-results portals under `src/portals/` also run in the terminal.

## Exact browser UI source

The original repository does include browser pages for viewing charts and result summaries:

- `charts/results.html`: single-run summary tables, equity/worth chart, candle chart with order markers, and order table.
- `charts/results-multi.html`: multi-run/permutation tables, sorting controls, and a Plotly heatmap.
- `charts/candles.html`: candle viewer.
- `charts/helpers.js` and `charts/charts.css`: shared chart and table code/styles.
- `src/helpers/charts.ts`: starts Express on fixed port `8000`, serves `charts/` statically, writes result JSON files into that same directory, and opens a local browser using an OS-specific shell command.
- `src/portals/results/run-results.ts` and `run-results-multi.ts`: terminal workflows that calculate BacktestJS statistics and invoke those browser pages after a run.

The pages use Lightweight Charts and Plotly from public CDNs. They fetch hard-coded `http://localhost:8000/*.json` endpoints. The chart pages are results viewers, not the application's complete backtesting interface: configuration, strategy management/execution, historical data download/import/export, and stored-result management are all handled by the Inquirer CLI portals.

## Runtime and storage requirements

The original package's dependencies include Express, Inquirer, `lightweight-charts`, `@prisma/client`, and `tulind`. Its package has no Node `engines` declaration. `prisma/schema.prisma` uses a local SQLite file at `file:./db/backtestJS.db` and stores candles, strategies, orders, and single/multi results. It does not have user or tenant ownership fields. The Binance helper performs direct exchange symbol requests; the framework package separately contains the unsafe `${symbol}USDT` fallback already documented in `backtesting-architecture-audit.md`.

The chart server writes one shared set of JSON files for each run and listens on `0.0.0.0` by default via Express's `app.listen(8000)`. It has no authentication, authorization, tenant partitioning, per-run identifiers, or API integration with Supabase. Those characteristics prevent running it as-is in a multi-user authenticated platform. The UI also depends on outbound CDN access for chart libraries and fonts.

## Integration-method assessment

1. **Mount original reusable React components:** not available; the source contains no such components or frontend module.
2. **Run its UI as a separate frontend service:** the original UI is not a standalone configurable frontend service. Running the CLI requires an interactive terminal, SQLite, strategies on disk, and local browser launching. A service would require substantial new API and application code.
3. **Embed the original pages:** possible only for the chart/result pages after changes. They hard-code localhost JSON URLs, rely on a shared mutable file set, and contain no auth. A secure embedding would require replacing those transports with owner-authorized per-run APIs, using platform session authorization, and changing asset/CDN handling. It would embed only the results viewer, not the CLI's data/strategy/configuration UI.
4. **Extract/adapt source:** the chart pages/helpers can be retained with Apache-2.0 attribution and adapted as a results viewer. The CLI workflows cannot be extracted into browser UI without creating new frontend controls and APIs. That would be a hybrid application, not the original complete BacktestJS browser UI.

## Isolated startup attempt

The repository was cloned to `C:\Users\user\AppData\Local\Temp\backtestjs-ui-audit`, outside the platform workspace. The documented `npm install` was attempted. The first attempt ended with a registry `ECONNRESET`. On retry, the install reached `tulind@0.8.20`, for which no prebuilt binary exists for this machine's Node 24 ABI (`node-v137`); its source-build fallback failed because Visual Studio C++ build tools are not installed. Therefore the original CLI could not be started in this environment, and a full browser-rendering smoke test was not possible. This is a runtime blocker in addition to the source architecture mismatch, not proof that a compatible older runtime can never run it.

The previous import error string, `Import .them not a function`, does not occur in either inspected repository. The installed framework import failure is independently reproducible and is caused by an ungenerated Prisma client. The original BacktestJS application import path also eagerly loads its SQLite Prisma helpers; the reported literal error needs its original stack trace for a more precise diagnosis.

## Decision and blocker

The original BacktestJS repository does not provide the requested full browser backtesting UI. It provides an interactive CLI plus genuine browser chart/report pages launched by that CLI. Integrating those pages as a protected result viewer is technically possible, but would require a platform API adapter and would not replace the CLI's configuration, strategy, or data-management flows. Calling that a complete integration of the original browser UI would be inaccurate.

Per the supplied procedure, implementation stops here before changing the Backtesting Centre or substituting another interface. No application UI files were changed for this assessment.

## Concrete alternative for approval

Approve a hybrid integration: retain/adapt the original Apache-2.0 `charts/` result pages as the results surface, replace their localhost file URLs with authenticated, owner-scoped platform APIs, and keep the platform's existing validated PostgreSQL/Supabase providers, queue, worker, RBAC, and execution settings as the data/execution workflow. This would preserve genuine BacktestJS chart UI code but would **not** be the original CLI workflow or a complete original BacktestJS browser app. The engine would remain the current platform replay unless a separate engine-parity review accepts a compatible engine.

Alternative: provide a separate BacktestJS browser application repository if a different browser product was intended.
