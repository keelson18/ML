import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getMarket } from '../src/lib/markets';
import { scannerMarketGroup, type ScannerMarketGroup } from '../src/lib/marketCapabilities';
import { runHistoricalCsvBacktest } from './backtest-ml-csv';

interface ManifestRun {
  symbol: string;
  timeframe: string;
  timezone: string;
  start: string;
  end: string;
  file?: string;
  bidFile?: string;
  askFile?: string;
  side: 'mid' | 'bid-ask';
  feeRatePerSide: number;
  spreadRateRoundTrip: number;
  slippageRatePerSide: number;
  minimumMoveAtr?: number;
  epochs?: number;
}
interface Manifest { runs: ManifestRun[] }

const GROUPS: ScannerMarketGroup[] = ['forex', 'crypto', 'gold', 'indices', 'commodities', 'stocks'];

function validateRun(value: unknown, index: number, manifestDirectory: string): {
  args: Record<string, string>; group: ScannerMarketGroup; symbol: string;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Manifest run ${index + 1} must be an object.`);
  const run = value as Record<string, unknown>;
  const required = ['symbol', 'timeframe', 'timezone', 'start', 'end', 'file', 'side'];
  for (const key of required) if (typeof run[key] !== 'string' || !(run[key] as string).trim()) {
    throw new Error(`Manifest run ${index + 1} is missing ${key}.`);
  }
  const singleMid = run.side === 'mid' && typeof run.file === 'string' && Boolean(run.file.trim())
    && run.bidFile === undefined && run.askFile === undefined;
  const paired = run.side === 'bid-ask' && typeof run.bidFile === 'string' && Boolean(run.bidFile.trim())
    && typeof run.askFile === 'string' && Boolean(run.askFile.trim()) && run.file === undefined;
  if (!singleMid && !paired) throw new Error(`Manifest run ${index + 1}: provide either file with side=mid, or bidFile and askFile with side=bid-ask.`);
  const symbol = (run.symbol as string).trim().toUpperCase();
  const market = getMarket(symbol);
  if (!market || !market.isActive) throw new Error(`Manifest run ${index + 1}: ${symbol} is not an active instrument in the market registry.`);
  const rate = (key: string) => {
    const item = run[key];
    if (typeof item !== 'number' || !Number.isFinite(item) || item < 0 || item >= 1) {
      throw new Error(`Manifest run ${index + 1}: ${key} must be a finite rate in [0, 1).`);
    }
    return String(item);
  };
  const timeframe = run.timeframe as string;
  if (!['1m', '5m', '1d', '15m', '30m', '1h', '4h'].includes(timeframe)) throw new Error(`Manifest run ${index + 1}: timeframe must be 1m, 5m, 1d, 15m, 30m, 1h or 4h.`);
  const start = Date.parse(run.start as string); const end = Date.parse(run.end as string);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) throw new Error(`Manifest run ${index + 1}: start/end must be increasing ISO dates.`);
  const args: Record<string, string> = {
    symbol, timeframe, timezone: (run.timezone as string).trim(),
    start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    ...(singleMid ? { file: resolve(manifestDirectory, run.file as string), side: 'mid' } : {
      'bid-file': resolve(manifestDirectory, run.bidFile as string), 'ask-file': resolve(manifestDirectory, run.askFile as string), side: 'bid-ask',
    }),
    'fee-per-side': rate('feeRatePerSide'),
    'spread-round-trip': rate('spreadRateRoundTrip'),
    'slippage-per-side': rate('slippageRatePerSide'),
  };
  if (run.minimumMoveAtr !== undefined) {
    if (typeof run.minimumMoveAtr !== 'number' || !Number.isFinite(run.minimumMoveAtr) || run.minimumMoveAtr < 0) {
      throw new Error(`Manifest run ${index + 1}: minimumMoveAtr must be non-negative.`);
    }
    args['minimum-move-atr'] = String(run.minimumMoveAtr);
  }
  if (run.epochs !== undefined) {
    if (typeof run.epochs !== 'number' || !Number.isInteger(run.epochs) || run.epochs < 1 || run.epochs > 2000) {
      throw new Error(`Manifest run ${index + 1}: epochs must be an integer from 1 to 2000.`);
    }
    args.epochs = String(run.epochs);
  }
  return { args, group: scannerMarketGroup(market), symbol };
}

export async function runHistoricalBacktestManifest(manifestPath: string) {
  const absolutePath = resolve(manifestPath);
  const raw = JSON.parse(await readFile(absolutePath, 'utf8')) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray((raw as Record<string, unknown>).runs)) {
    throw new Error('Manifest must be a JSON object containing a runs array.');
  }
  const entries = (raw as Manifest).runs;
  if (entries.length < 1 || entries.length > 100) throw new Error('Manifest must contain between 1 and 100 instrument runs.');
  const validated = entries.map((entry, index) => validateRun(entry, index, dirname(absolutePath)));
  const seen = new Set<string>();
  for (const entry of validated) {
    const key = `${entry.symbol}:${entry.args.timeframe}`;
    if (seen.has(key)) throw new Error(`Manifest contains duplicate run ${key}.`);
    seen.add(key);
  }

  const reports: Array<{ symbol: string; group: ScannerMarketGroup; status: 'success' | 'failed'; report?: unknown; error?: string }> = [];
  for (const entry of validated) {
    try {
      const report = await runHistoricalCsvBacktest(entry.args);
      reports.push({ symbol: entry.symbol, group: entry.group, status: 'success', report });
    } catch (error) {
      reports.push({ symbol: entry.symbol, group: entry.group, status: 'failed',
        error: error instanceof Error ? error.message : 'Historical backtest failed.' });
    }
  }
  const coveredGroups = GROUPS.filter((group) => reports.some((report) => report.group === group && report.status === 'success'));
  const failedGroups = GROUPS.filter((group) => reports.some((report) => report.group === group && report.status === 'failed'));
  return {
    status: reports.every((report) => report.status === 'success') ? 'completed' : 'completed-with-errors',
    warning: 'Offline research only. Results do not establish a durable edge or authorize model promotion.',
    summary: {
      requestedInstruments: validated.length,
      successfulInstruments: reports.filter((report) => report.status === 'success').length,
      failedInstruments: reports.filter((report) => report.status === 'failed').length,
      coveredMarketGroups: coveredGroups,
      missingMarketGroups: GROUPS.filter((group) => !coveredGroups.includes(group)),
      groupsWithFailures: failedGroups,
    },
    reports,
    promotionEligible: false,
    generatedAt: new Date().toISOString(),
  };
}

async function main() {
  const manifestFlag = process.argv.find((value) => value.startsWith('--manifest='));
  if (!manifestFlag) throw new Error('Provide --manifest=path/to/manifest.json.');
  const report = await runHistoricalBacktestManifest(manifestFlag.slice('--manifest='.length));
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Historical backtest manifest failed.');
    process.exitCode = 1;
  });
}
