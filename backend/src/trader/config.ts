// Parses all trader-domain limits and timeframes before trader services are constructed.
import { z } from 'zod';
import { TIMEFRAMES } from '../../../src/lib/types';
import { SETUP_TYPES } from './constants';

const timeframeValues = TIMEFRAMES.map(({ value }) => value) as [string, ...string[]];
const csv = (fallback: string, allowedValues: readonly string[]) => z.string().default(fallback)
  .transform((value) => value.split(',').map((entry) => entry.trim()).filter(Boolean))
  .pipe(z.array(z.enum(allowedValues as [string, ...string[]])).min(1));
function parseSpreadMap(raw: string, context: z.RefinementCtx, description: string): unknown {
  const value = raw.replace(/^\\uFEFF/, '').trim();
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      context.addIssue({ code: 'custom', message: `must be a JSON object mapping symbols to numeric ${description}` });
      return z.NEVER;
    }
    return parsed;
  } catch {
    context.addIssue({ code: 'custom', message: 'must contain valid JSON object syntax' });
    return z.NEVER;
  }
}

// Legacy fraction: 0.0005 means 0.05% of the instrument price.
const spreadRatesJson = z.string().default('{}').transform((raw, context) =>
  parseSpreadMap(raw, context, 'spread fractions'))
  .pipe(z.record(z.string().regex(/^[A-Z0-9._-]{1,30}$/), z.number().finite().min(0).max(1)));

// Absolute quote-price units: BTCUSD 20 means a $20 full bid/ask spread.
// Converted to a fraction using the latest verified market price at decision time.
const spreadValuesJson = z.string().default('{}').transform((raw, context) =>
  parseSpreadMap(raw, context, 'absolute spread values'))
  .pipe(z.record(z.string().regex(/^[A-Z0-9._-]{1,30}$/), z.number().finite().min(0).max(1000000)));

// Fee and slippage overrides are fractional rates charged per side, not round-trip totals.
// For example, 0.0004 means 0.04% on each side of the trade.
const perSideCostRatesJson = z.string().default('{}').transform((raw, context) =>
  parseSpreadMap(raw, context, 'per-side fractional cost rates'))
  .pipe(z.record(z.string().regex(/^[A-Z0-9._-]{1,30}$/), z.number().finite().min(0).max(1)));

const traderConfigSchema = z.object({
  TRADER_STARTING_EQUITY: z.coerce.number().finite().positive().default(100_000),
  ACCOUNTING_RECONCILIATION_TOLERANCE: z.coerce.number().finite().nonnegative().default(0.01),
  RISK_PER_TRADE_PCT: z.coerce.number().finite().positive().max(100).default(0.5),
  MAX_PORTFOLIO_HEAT_PCT: z.coerce.number().finite().positive().max(100).default(2),
  MAX_GROSS_EXPOSURE_PCT: z.coerce.number().finite().positive().max(100).default(50),
  MAX_SYMBOL_EXPOSURE_PCT: z.coerce.number().finite().positive().max(100).default(25),
  MAX_CONCURRENT_POSITIONS: z.coerce.number().int().positive().default(3),
  MAX_TRADES_PER_DAY: z.coerce.number().int().positive().default(3),
  MAX_TRADES_PER_SYMBOL_PER_DAY: z.coerce.number().int().positive().default(1),
  MAX_CORRELATED_POSITIONS: z.coerce.number().int().min(1).max(2).default(1),
  DAILY_LOSS_STOP_PCT: z.coerce.number().finite().positive().max(100).default(2),
  WEEKLY_LOSS_STOP_PCT: z.coerce.number().finite().positive().max(100).default(5),
  MAX_DRAWDOWN_PCT: z.coerce.number().finite().positive().max(100).default(20),
  LOSS_STREAK_LIMIT: z.coerce.number().int().positive().default(3),
  LOSS_STREAK_COOLDOWN_BARS: z.coerce.number().int().positive().default(24),
  MIN_RR: z.coerce.number().finite().positive().default(2),
  FEE_RATE: z.coerce.number().finite().min(0).max(1).default(0.001),
  SLIPPAGE_RATE: z.coerce.number().finite().min(0).max(1).default(0.0005),
  FEE_RATES_JSON: perSideCostRatesJson,
  SLIPPAGE_RATES_JSON: perSideCostRatesJson,
  SPREAD_RATES_JSON: spreadRatesJson,
  SPREAD_VALUES_JSON: spreadValuesJson,
  HTF_TIMEFRAMES: csv('4h,1d', timeframeValues),
  SETUP_TIMEFRAME: z.literal('1h').default('1h'),
  TRIGGER_TIMEFRAMES: csv('15m,1h', timeframeValues).refine((values) => values[0] === '15m'),
  MGMT_TIMEFRAME: z.literal('5m').default('5m'),
  PLAN_EXPIRY_BARS: z.coerce.number().int().positive().default(24),
  SETUP_EXPIRY_BARS: z.coerce.number().int().positive().default(3),
  CLOSE_GRACE_MS: z.coerce.number().int().nonnegative().default(7_000),
  MAX_ENTRY_AGE_BARS: z.coerce.number().int().positive().default(2),
  SCHEDULER_MAX_CATCH_UP_BARS: z.coerce.number().int().positive().max(1000).default(100),
  SCHEDULER_JITTER_MS: z.coerce.number().int().nonnegative().default(1_000),
  MAX_CONSECUTIVE_PROVIDER_FAILURES: z.coerce.number().int().positive().default(3),
  MIN_TRADES_FOR_STATS: z.coerce.number().int().positive().default(30),
  BOOTSTRAP_ITERATIONS: z.coerce.number().int().positive().max(20_000).default(1_000),
  BOOTSTRAP_CONFIDENCE_LEVEL: z.coerce.number().finite().gt(0.5).lt(1).default(0.95),
  CALIBRATION_RELIABILITY_BINS: z.coerce.number().int().min(2).max(100).default(10),
  RESEARCH_RANDOM_SEED: z.coerce.number().int().default(42),
  MIN_FORWARD_TRADES: z.coerce.number().int().positive().default(100),
  MIN_FORWARD_DAYS: z.coerce.number().int().positive().default(90),
  MIN_RANDOM_BASELINE_RUNS: z.coerce.number().int().positive().default(1_000),
  SHADOW_MODE_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  PROMOTED_SETUP_TYPES: z.string().default('').transform((value) => value.split(',').map((entry) => entry.trim()).filter(Boolean)).pipe(z.array(z.enum(SETUP_TYPES))),
  BREAK_EVEN_R: z.coerce.number().finite().positive().default(1),
  TRAIL_START_R: z.coerce.number().finite().positive().default(2),
  TRAILING_ATR_MULTIPLE: z.coerce.number().finite().positive().default(2),
  TIME_STOP_BARS: z.coerce.number().int().positive().default(96),
  TIME_STOP_MIN_PROGRESS_R: z.coerce.number().finite().nonnegative().default(0.25),
  ALLOWED_GRADES: csv('A,B', ['A', 'B', 'C']),
  ALLOWED_SETUP_TYPES: csv(SETUP_TYPES.join(','), SETUP_TYPES),
  WATCHLIST_MAX_SIZE: z.coerce.number().int().positive().default(12),
  STALE_DATA_BLOCKS_ENTRIES: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
}).superRefine((config, context) => {
  for (const symbol of Object.keys(config.SPREAD_VALUES_JSON)) {
    if (config.SPREAD_RATES_JSON[symbol] !== undefined) {
      context.addIssue({
        code: 'custom',
        path: ['SPREAD_VALUES_JSON', symbol],
        message: `${symbol} cannot be configured as both an absolute spread value and a fractional spread rate`,
      });
    }
  }
});

export type TraderConfig = z.infer<typeof traderConfigSchema> & { eventBlackoutMinImpact: 'low' | 'medium' | 'high' };

export function parseTraderConfig(source: NodeJS.ProcessEnv = process.env): TraderConfig {
  const result = traderConfigSchema.safeParse(source);
  if (!result.success) {
    const issue = result.error.issues[0];
    const variable = issue?.path[0] ?? 'trader configuration';
    const detail = issue?.message ?? 'value did not match the expected schema';
    throw new Error(`${String(variable)} has an invalid trader configuration value: ${detail}.`);
  }
  return { ...result.data, eventBlackoutMinImpact: 'medium' };
}

export const traderConfig = parseTraderConfig();

export interface ExecutionCostRates {
  feeRatePerSide: number;
  slippageRatePerSide: number;
}

/** Per-symbol overrides take precedence; global rates remain explicit fallbacks. */
export function resolveExecutionCostRates(
  symbol: string,
  config: Pick<TraderConfig, 'FEE_RATE' | 'SLIPPAGE_RATE' | 'FEE_RATES_JSON' | 'SLIPPAGE_RATES_JSON'> = traderConfig,
): ExecutionCostRates {
  return {
    feeRatePerSide: config.FEE_RATES_JSON[symbol] ?? config.FEE_RATE,
    slippageRatePerSide: config.SLIPPAGE_RATES_JSON[symbol] ?? config.SLIPPAGE_RATE,
  };
}

export interface ResolvedSpreadRate {
  /** Full bid/ask width as a fraction of the verified reference price. */
  spreadRate: number;
  /** False when the symbol has no explicit spread assumption; zero is not a free-spread assertion. */
  configured: boolean;
}

/** Resolve full spread width. Absolute quote-price values require a verified positive execution-time reference price. */
export function resolveSpreadRate(
  symbol: string,
  referencePrice: number,
  config: Pick<TraderConfig, 'SPREAD_RATES_JSON' | 'SPREAD_VALUES_JSON'> = traderConfig,
): ResolvedSpreadRate {
  const absoluteSpread = config.SPREAD_VALUES_JSON[symbol];
  if (absoluteSpread !== undefined) {
    if (!Number.isFinite(referencePrice) || referencePrice <= 0) {
      throw new Error(`A positive verified reference price is required to resolve the absolute spread for ${symbol}.`);
    }
    const spreadRate = absoluteSpread / referencePrice;
    if (!Number.isFinite(spreadRate) || spreadRate < 0 || spreadRate >= 1) {
      throw new Error(`The configured absolute spread for ${symbol} is outside the supported range at the reference price.`);
    }
    return { spreadRate, configured: true };
  }
  const fractionalSpread = config.SPREAD_RATES_JSON[symbol];
  return fractionalSpread === undefined ? { spreadRate: 0, configured: false } : { spreadRate: fractionalSpread, configured: true };
}
