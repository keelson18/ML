# Platform UI modernization

## Scope and baseline

Implemented the UI foundation and first page migration slices from the supplied MUI + shadcn/ui platform-wide modernization prompt in the existing React 18, TypeScript, Vite, and Tailwind 3 application. This work does not complete the prompt's requirement to visually migrate every screen. The repository was on `main` at `967287907225275246fcb8adb912aa79355b0788` when inspected. The trend/regime-engine files already staged in the index were left as they were.

Later follow-up: the user asked to return the authenticated UI to its prior appearance while retaining MUI and shadcn. The compact sidebar and its special test/check behavior were removed; the pre-existing authenticated screen markup and page layouts were restored from the checked-out baseline, then shadcn Button/Input were reapplied with the prior styling classes. MUI X Data Grid remains limited to Backtesting trades, styled as a compact table. Landing page files were left unchanged during this follow-up.

The local checkout's `.git` metadata is read-only in this environment. A fresh `git fetch origin main` therefore could not update `FETCH_HEAD`; the implementation uses the checked-out source and commit above. The package registry was available for dependency installation.

## What changed

- Added the shadcn CLI configuration in `components.json`, semantic Tailwind aliases, and shared CSS-variable tokens that map to the app's existing light and dark palettes. Tailwind 3 and the existing theme context remain in place.
- Added locally owned shadcn-style primitives in `src/components/ui`: Button, Input, Badge, Alert, Card, EmptyState, Separator, Skeleton, and Tabs. The Button uses Radix Slot and class-variance-authority; shared utilities live in `src/lib/ui.ts` and `src/lib/utils.ts`.
- Added a theme bootstrap script so the saved/system theme is applied before the application renders, and connected MUI to the same theme tokens through `MuiThemeBridge`.
- Added an accessible compact desktop sidebar control and updated the UI layout guard and its test to validate the new compact/expanded behavior. Dense 9–11px utility labels were raised to the 12px `text-xs` floor.
- Standardized PageFrame headings and descriptions with semantic section labels.
- Migrated Markets, Signal Intelligence, and Strategy Lab controls and states to shared primitives. Markets and signals tables have accessible captions and scoped column headers; signal row selection is keyboard accessible. Existing market and signal API/data behavior was retained.
- Replaced the Backtesting trades table with the free MUI X Community Data Grid. It displays the existing backtest trade rows, supports sorting, filtering, pagination and column selection, and keeps the existing row-to-chart selection behavior. It does not create or simulate trades.
- Updated AuthScreen inputs and actions to use shared primitives while preserving the existing validation and auth calls.

## Routing and migration inventory

The authenticated shell routes Dashboard, Markets, Terminal, Signal Intelligence, Strategy Lab, Backtesting, Watchlists, Alerts, News, Risk, AI Learning, Admin, Knowledge Base, and Settings. Landing, login, and signup are separate flows. Existing admin-only routing and capability checks were preserved.

Shared tokens and the theme bridge apply platform-wide. The most direct page-level component migrations are Markets, Signal Intelligence, Strategy Lab, Backtesting trades, and AuthScreen. Other routed pages continue to use their existing page-specific components and CSS, now inheriting the shared theme tokens. They were not rewritten wholesale. `AIAnalysis.tsx`, `TraderDesk.tsx`, `PortfolioPage.tsx`, and `ExplainableTrade.tsx` are present in the source tree but are not currently part of the observed top-level route map; they were retained.

| Page/workflow | Current status |
| --- | --- |
| Public landing | Existing content and auth navigation retained; shared palette applies. Landing workflow tests pass. |
| Sign in / sign up | Existing Supabase calls and validation retained; fields and primary/mode actions use shared Input/Button. Recovery/OTP was not present as a separately routed screen in the inspected UI. |
| Dashboard | Existing real-data panels retained; theme action uses shared Button. No data source or decision authority changed. |
| Trading Terminal | Existing terminal and Lightweight Charts workflow retained; no chart or market-data path changed. |
| Markets / watchlist | Migrated to shared primitives and accessible native table; actual provider-backed data flow retained. |
| Signal Intelligence | Migrated to shared primitives and accessible selection/table semantics; backend signals and lifecycle retained. |
| Strategy Lab | Library and state controls migrated to shared primitives; existing strategy registry/data retained. |
| Backtesting Centre | Trade-result table uses MUI X Community Data Grid over the existing completed-run rows. Other configuration, result, journal, robustness, optimization, replay, and saved-run panels retain their established UI. |
| AI Learning | Existing admin-only screen retained; shared global tokens apply. |
| Autonomous Command Centre | Existing real monitoring workflow retained; no static activity or new data path introduced. |
| Risk Management | Existing exposure and risk-gate presentation retained; no editability or risk behavior changed. |
| AI Coach | Existing authenticated floating coach retained; chat service and streaming behavior unchanged. |
| Alerts / notifications | Existing persisted alert workflow retained; no placeholder notifications added. |
| News | Existing provider-backed page retained. |
| Watchlists | Existing saved-list workflow retained. |
| Admin / diagnostics | Existing admin and super-admin gates and diagnostics retained; no secrets or configuration display changes. |
| Knowledge Base / CMS | Existing published view and admin CMS flows retained. |
| Settings / account | Existing settings and validation retained; page-specific fields were not rewritten. |
| Mobile navigation | Existing mobile navigation retained; desktop sidebar adds accessible compact mode. |

This is a foundation plus selected workflow migration, not a claim that every screen has been visually reworked. A full visual/accessibility review across every page, color mode, and viewport remains outstanding.

## Dependencies and compatibility

Added MUI Material, MUI X Data Grid Community, Emotion, `react-is` pinned to the installed React 18 line, Radix Slot, class-variance-authority, Geist font files, and the shadcn CLI. No paid MUI X package was added. Removed the unused direct `cn` dependency emitted by CLI initialization; the shadcn CLI's own transitive `cn` dependency remains in the lockfiles. Both npm and pnpm lockfiles are synchronized. The initial CLI generated files under an invalid alias before the project alias was configured; those artifacts were removed and the final primitives live under `src/components/ui`.

References checked: [shadcn/ui Vite installation](https://ui.shadcn.com/docs/installation/vite), [MUI installation](https://mui.com/material-ui/getting-started/installation/), and [MUI X Data Grid](https://mui.com/x/react-data-grid/).

## Data, access, and limitations

No backend API, database schema, Supabase migration, or market-data ownership change was made for this UI task. Existing route access gates remain. No credentials were added to browser code. MUI Data Grid is used only for the existing backtest trade display. Most existing tables remain native HTML tables. The remaining routed page-specific visual components are not yet fully migrated to the shared primitive set.

No obsolete UI component was removed: source-tree presence alone did not prove any component was safe to delete. The largest outstanding technical item is the Backtesting page chunk size noted below. Functional browser/visual checks at desktop, tablet, and mobile widths were not automated in this run; themes, overlays, and overflow still need manual review. The established responsive behavior and role gates were preserved, but full WCAG 2.2 AA conformance is not claimed.

## Verification

- `npm run typecheck` — passed.
- `npm run backend:typecheck` — passed.
- `npm run lint` — passed.
- `npm run check:ui-layout` — passed; zero text utilities below the configured 12px floor and compact navigation control detected.
- `npm run check:priority-test-stubs` — passed; 40 test files scanned.
- Focused UI tests — passed; 6 files and 13 tests.
- `npm test -- --run` — passed; 108 files and 669 tests.
- `npm run build` — passed. Vite emitted its chunk-size warning for the 897.57 kB Backtesting page chunk (254.03 kB gzip), which contains MUI X Data Grid.

The first focused test attempt under the default sandbox failed to spawn esbuild (`EPERM`); rerunning with process-spawn permission passed. This was an environment restriction, not a test failure.

## Recommended follow-up

1. Continue page-by-page conversion of Admin, AI Learning, Risk, Alerts, Coach, Settings, and the remaining Backtesting panels to shared primitives, testing each workflow as it changes.
2. Add browser-level checks for role-gated routes, mobile navigation, form error associations, themes, keyboard access, and no-overflow behavior at representative viewport sizes.
3. Reduce or defer the MUI Data Grid bundle and confirm the chunk warning is resolved without weakening the table workflow.
4. Inspect nested admin/backtesting tabs and modals in a browser to complete the full visual and destructive-action confirmation audit.
