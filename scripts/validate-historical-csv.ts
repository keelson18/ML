// Validate a manually exported local CSV without uploading, storing, or printing candle data.
import { createReadStream } from 'node:fs';
import { CsvHistoricalDataSource, type CsvSideFile } from '../backend/src/trader/historical-data-source';
import type { Timeframe } from '../src/lib/types';

function parseArguments(args: string[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const argument of args) {
    const match = /^--([a-z-]+)=(.+)$/.exec(argument);
    if (!match || values[match[1]!]) throw new Error('Use unique --name=value arguments.');
    values[match[1]!] = match[2]!;
  }
  const allowed = new Set(['symbol', 'source-timeframe', 'timeframe', 'timezone', 'start', 'end', 'file', 'side', 'bid', 'ask']);
  if (Object.keys(values).some((name) => !allowed.has(name))) throw new Error('Unknown CSV validation option.');
  return values;
}

function localFile(path: string): CsvSideFile { return { open: () => createReadStream(path) }; }

async function main() {
  const args = parseArguments(process.argv.slice(2));
  if (args['source-timeframe'] !== '1m' || !args.symbol || !args.timezone || !args.start || !args.end || !args.timeframe) {
    throw new Error('Specify symbol, source-timeframe=1m, output timeframe, timezone, start, and end explicitly.');
  }
  const single = Boolean(args.file); const paired = Boolean(args.bid) && Boolean(args.ask);
  if (single === paired || (args.bid && !args.ask) || (args.ask && !args.bid)) throw new Error('Provide --file or both --bid and --ask paths.');
  // Require a declared bid/ask/mid side for single-file inputs; paired inputs name each side explicitly.
  if (single && !['bid', 'ask', 'mid'].includes(args.side ?? '')) throw new Error('A single file requires --side=bid, --side=ask, or --side=mid.');
  if (paired && args.side) throw new Error('--side applies only when --file is used.');
  const timeframe = args.timeframe as Timeframe;
  const source = new CsvHistoricalDataSource({ symbol: args.symbol, timeframe: '1m', timezone: args.timezone,
    ...(single ? { single: localFile(args.file!), singleSide: args.side as 'bid' | 'ask' | 'mid' } : { bid: localFile(args.bid!), ask: localFile(args.ask!) }) });
  const result = await source.load({ symbol: args.symbol, timeframe, startMs: Date.parse(args.start), endMs: Date.parse(args.end) });
  console.log(JSON.stringify({ status: 'validated-local-input', symbol: result.symbol, provider: result.provider,
    sourceInstrument: result.sourceInstrument, timeframe: result.timeframe, priceSide: result.priceSide, spreadMode: result.spreadMode,
    coverage: result.coverage, quality: result.quality, dataHash: result.dataHash, fileHashes: result.fileHashes }));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'CSV validation failed.');
  process.exitCode = 1;
});
