// Robustness summaries are descriptive and never feed strategy promotion or paper entries.
import type { BacktestRequest, BacktestResult, BacktestRun } from '../../lib/backend-api';

export interface RobustnessSummary {
  bootstrap: { lower: number; median: number; upper: number; samples: number } | null;
  split: { boundary: number; inSampleReturn: number | null; outOfSampleReturn: number | null; inSampleTrades: number; outOfSampleTrades: number };
  randomBaseline: BacktestResult['randomBaseline'] | null;
}

// Seed trade resampling from the dataset identity for repeatable estimates on the same run.
export function buildRobustnessSummary(result: BacktestResult, request: BacktestRequest): RobustnessSummary {
  const returns = result.trades.map((trade) => trade.rMultipleAfterCosts).filter(Number.isFinite);
  let state = Number.parseInt(result.datasetId.slice(0, 8), 16) || 1;
  const random = () => { state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0; return state / 4_294_967_296; };
  const means = returns.length ? Array.from({ length: 2000 }, () => {
    let total = 0;
    for (let index = 0; index < returns.length; index += 1) total += returns[Math.floor(random() * returns.length)]!;
    return total / returns.length;
  }).sort((left, right) => left - right) : [];
  const at = (fraction: number) => means[Math.floor((means.length - 1) * fraction)] ?? null;
  const equity = result.equityCurve.filter((point) => point.equity !== null);
  const boundary = result.source.range.start + (result.source.range.end - result.source.range.start) / 2;
  const before = equity.filter((point) => point.time < boundary).at(-1)?.equity ?? null;
  const after = equity.filter((point) => point.time >= boundary);
  const firstAfter = after[0]?.equity ?? null; const last = after.at(-1)?.equity ?? null;
  return {
    bootstrap: means.length ? { lower: at(0.025)!, median: at(0.5)!, upper: at(0.975)!, samples: returns.length } : null,
    split: { boundary, inSampleReturn: before === null ? null : before / request.initialEquity - 1,
      outOfSampleReturn: firstAfter && last !== null ? last / firstAfter - 1 : null,
      inSampleTrades: result.trades.filter((trade) => trade.entryTime < boundary).length,
      outOfSampleTrades: result.trades.filter((trade) => trade.entryTime >= boundary).length },
    randomBaseline: result.randomBaseline ?? null,
  };
}

// Summaries for saved runs use their own request/result pair, avoiding mixed-current-input reporting.
export function summarizeSavedRun(run: BacktestRun): { id: string; symbol: string; timeframe: string; range: string; provider: string; status: string; netReturn: number | null; trades: number } {
  const ending = run.result?.equityCurve.at(-1)?.equity ?? null;
  const rangeEnd = new Date(Date.parse(run.request.end) - 1).toISOString().slice(0, 10);
  return { id: run.id, symbol: run.request.symbol, timeframe: run.request.timeframe,
    range: `${run.request.start.slice(0, 10)} – ${rangeEnd}`, provider: run.result?.source.provider ?? 'N/A', status: run.status,
    netReturn: ending === null ? null : ending / run.request.initialEquity - 1, trades: run.result?.trades.length ?? 0 };
}
