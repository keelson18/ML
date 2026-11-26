// A bounded single expanding split selects only stop distance on the earlier training interval.
import type { BacktestRequest, BacktestRun } from '../../lib/backend-api';
import { cancelBacktestRun, createBacktestRun, fetchBacktestRun } from '../../lib/backend-api';
import { buildBacktestReport } from './backtest-report';

export interface WalkForwardPlan { candidates: BacktestRequest[]; trainingEnd: string; testStart: string }
export interface WalkForwardResult {
  variantsTried: number; selectedStopAtrMultiple: number; trainingReturn: number;
  testReturn: number | null; testTrades: number; provider: string; sourceInstrument: string; codeRevision: string;
}
export interface CostSensitivityResult {
  multiplier: number; feeRate: number; slippageRate: number; netReturn: number | null; trades: number;
}

// Stay inside the server schema's explicit cost bounds and avoid duplicate base-cost jobs.
export function makeCostSensitivityScenarios(request: BacktestRequest): Array<{ multiplier: number; feeRate: number; slippageRate: number }> {
  return [0.5, 2].map((multiplier) => ({ multiplier, feeRate: request.feeRate * multiplier,
    slippageRate: request.slippageRate * multiplier }))
    .filter((item) => item.feeRate <= 0.05 && item.slippageRate <= 0.05
      && (item.feeRate !== request.feeRate || item.slippageRate !== request.slippageRate));
}

// Keep the parameter grid small and create a strict chronological train/test boundary.
export function makeWalkForwardPlan(request: BacktestRequest): WalkForwardPlan {
  const start = Date.parse(request.start); const end = Date.parse(request.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 20 * 86_400_000) {
    throw new Error('Walk-forward needs at least 20 days so both intervals can be evaluated.');
  }
  const split = new Date(start + Math.floor((end - start) / 2)).toISOString();
  const stops = [...new Set([request.stopAtrMultiple * 0.75, request.stopAtrMultiple, request.stopAtrMultiple * 1.25]
    .map((value) => Math.min(5, Math.max(0.25, Number(value.toFixed(2))))))];
  return { candidates: stops.map((stopAtrMultiple) => ({ ...request, end: split, stopAtrMultiple, randomBaseline: false })),
    trainingEnd: split, testStart: split };
}

async function runToCompletion(request: BacktestRequest, shouldStop: () => boolean): Promise<BacktestRun> {
  const queued = await createBacktestRun(request);
  while (true) {
    if (shouldStop()) {
      await cancelBacktestRun(queued.id);
      throw new Error('Walk-forward stopped.');
    }
    const run = await fetchBacktestRun(queued.id);
    if (run.status === 'completed' && run.result) return run;
    if (run.status === 'failed' || run.status === 'cancelled') throw new Error(`A walk-forward replay ended as ${run.error_code ?? run.status}.`);
    await new Promise((resolve) => window.setTimeout(resolve, 1200));
  }
}

// Compare actual server replays at lower and doubled costs, rejecting changed source snapshots.
export async function runCostSensitivity(request: BacktestRequest, reference: BacktestRun['result'], shouldStop: () => boolean,
  onStage: (value: string) => void): Promise<CostSensitivityResult[]> {
  if (!reference) throw new Error('Load a completed replay before running cost sensitivity.');
  const source = reference.source;
  const scenarios = makeCostSensitivityScenarios(request);
  const results: CostSensitivityResult[] = [];
  for (const [index, scenario] of scenarios.entries()) {
    onStage(`Replaying ${scenario.multiplier}× costs (${index + 1} of ${scenarios.length})`);
    const variant = await runToCompletion({ ...request, feeRate: scenario.feeRate, slippageRate: scenario.slippageRate,
      randomBaseline: false }, shouldStop);
    const variantSource = variant.result!.source;
    if (variantSource.provider !== source.provider || variantSource.sourceInstrument !== source.sourceInstrument
      || variantSource.codeRevision !== source.codeRevision || variantSource.dataHash !== source.dataHash) {
      throw new Error('Cost sensitivity data or code identity changed; results were not compared.');
    }
    results.push({ ...scenario, netReturn: buildBacktestReport(variant.result!, variant.request).netReturn,
      trades: variant.result!.trades.length });
  }
  return results;
}

// Train each candidate independently, select on training return only, then execute one later test interval.
export async function runSingleWalkForward(request: BacktestRequest, shouldStop: () => boolean, onStage: (value: string) => void): Promise<WalkForwardResult> {
  const plan = makeWalkForwardPlan(request);
  const candidates: Array<{ request: BacktestRequest; run: BacktestRun; netReturn: number }> = [];
  for (const [index, candidate] of plan.candidates.entries()) {
    onStage(`Training variant ${index + 1} of ${plan.candidates.length}`);
    const run = await runToCompletion(candidate, shouldStop);
    const netReturn = buildBacktestReport(run.result!, run.request).netReturn;
    if (netReturn === null) throw new Error('A training replay has no complete marked equity result.');
    candidates.push({ request: candidate, run, netReturn });
  }
  const best = candidates.slice().sort((left, right) => right.netReturn - left.netReturn)[0]!;
  onStage(`Testing selected ${best.request.stopAtrMultiple.toFixed(2)} ATR stop on the later interval`);
  const testRequest = { ...request, start: plan.testStart, stopAtrMultiple: best.request.stopAtrMultiple, randomBaseline: false };
  const testRun = await runToCompletion(testRequest, shouldStop);
  const trainingIdentity = best.run.result!.source;
  const testIdentity = testRun.result!.source;
  if (trainingIdentity.provider !== testIdentity.provider || trainingIdentity.sourceInstrument !== testIdentity.sourceInstrument
    || trainingIdentity.codeRevision !== testIdentity.codeRevision) {
    throw new Error('Walk-forward source or code identity changed between training and test.');
  }
  return { variantsTried: candidates.length, selectedStopAtrMultiple: best.request.stopAtrMultiple,
    trainingReturn: best.netReturn, testReturn: buildBacktestReport(testRun.result!, testRequest).netReturn,
    testTrades: testRun.result!.trades.length, provider: testIdentity.provider,
    sourceInstrument: testIdentity.sourceInstrument, codeRevision: testIdentity.codeRevision };
}
