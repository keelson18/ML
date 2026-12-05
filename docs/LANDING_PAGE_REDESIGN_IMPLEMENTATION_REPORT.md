# Landing page redesign implementation

## Summary

Redesigned the existing public landing page in the React application as an original, product-focused market research site. The visual direction uses the Traders Casa site as a quality and marketing-structure reference only; no branding, assets, testimonials, performance claims, or copy were copied. The page reuses the existing shadcn-style Button, lucide-react, CSS tokens, and `ThemeContext`.

The inspected checkout was branch `main` at `967287907225275246fcb8adb912aa79355b0788`. Existing staged trend-engine changes and other unrelated working-tree changes were preserved. The Git remote is `https://github.com/keelson18/ML.git`; `git ls-remote origin HEAD refs/heads/main` could not connect to GitHub from this environment, so remote HEAD could not be independently checked.

## Landing sections

- Sticky responsive navigation with real platform anchors, theme toggle, sign-in, registration, and an Escape-dismissible mobile navigation menu.
- Dark hero with concise research positioning, sign-in and registration actions, a scroll-to-platform CTA, and a restrained animated WaveMesh.
- Static product-interface overview labeled as an illustration. It contains no market prices, signals, backtest values, or performance metrics.
- Five capability areas for market intelligence, strategy intelligence, explainable decisions, research/validation, and monitoring, qualified by backend/configuration availability.
- Observe → Investigate → Analyze → Validate → Learn workflow.
- Crypto, forex, commodity, index, and stock coverage with the configured provider names and limitations reflected from `marketCapabilities.ts`.
- Evidence and risk philosophy, native keyboard-accessible FAQ disclosures, final CTA, and footer navigation.

No legal URLs were added because the inspected application has no existing public legal destinations. The copy does not claim universal live coverage, predictive accuracy, or trading returns. It states that the platform does not execute live trades.

## WaveMesh integration

Created `src/components/ui/wave-mesh.tsx` as a decorative canvas mesh because the attached text did not include a source implementation. The effect uses a stable module-level default color list; draws once and stops for reduced-motion preferences; pauses when offscreen or when the tab is hidden; throttles canvas redraws to approximately 24 fps on desktop and 11 fps on small screens; caps device-pixel ratio; responds to resizing; and disconnects observers, event listeners, and animation frames on cleanup. Missing canvas context leaves the hero's CSS background intact. The canvas is `aria-hidden`, ignores pointer events, and is behind all content.

The background intentionally remains dark in both application themes to keep text contrast stable. The rest of the page follows existing theme tokens.

## Files

Created:

- `src/components/ui/wave-mesh.tsx` and `src/components/ui/wave-mesh.test.tsx`
- `src/components/landing/LandingNavbar.tsx`
- `src/components/landing/LandingHero.tsx`
- `src/components/landing/LandingSections.tsx`
- `src/components/landing/landing.css`
- `public/qi-mark.svg`
- `docs/LANDING_PAGE_REDESIGN_IMPLEMENTATION_REPORT.md`

Modified:

- `src/components/LandingPage.tsx` and `src/components/LandingPage.test.tsx`
- `index.html` (platform-specific title, description, Open Graph text, theme color, and favicon; removed the unrelated default Bolt social image)

No dependencies were added or changed. MUI is not used by the landing page. Existing `onSignIn`, `onSignUp`, `ThemeContext`, routing, and authentication screens remain in use. No backend, provider, decision-engine, or internal application screen changes were made for this task.

## Verification

- `npm run typecheck` — passed.
- `npm run lint` — passed.
- `npm test -- --run src/components/LandingPage.test.tsx src/components/ui/wave-mesh.test.tsx` — passed; 2 files, 3 tests.
- `npm run build` — passed. Existing Vite warning remains for the Backtesting chunk (897.57 kB minified, 254.03 kB gzip); it is unrelated to the landing page.
- `git diff --check` — no whitespace errors (the repository reports existing CRLF-to-LF notices for other files).

Vitest and Vite required process-spawn permission because the default sandbox returned `EPERM`. An initial test/build run also exposed a Lucide icon unavailable in the pinned version; it was replaced with the supported `HelpCircle`, then typecheck, focused tests, lint, and build passed.

## Remaining verification limits

Browser visual testing at desktop/tablet/mobile sizes, mobile menu interaction with a real browser, browser-console inspection, and actual canvas reduced-motion/offscreen lifecycle tests were not available in this run. Responsive layouts and interactions are implemented and covered by static rendering/type checks, but those browser checks are still recommended. The landing page uses an illustrative relationship map, not a market chart or live interface data.
