import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(
  new URL('../supabase/migrations/20261229000000_ml_backtest_jobs.sql', import.meta.url),
  'utf8',
);

describe('isolated ML backtest jobs migration contract', () => {
  it('keeps ML jobs separate from Trend Pullback backtest records', () => {
    expect(migration).toContain('CREATE TABLE public.ml_backtest_runs');
    expect(migration).not.toContain('ALTER TABLE public.backtest_runs');
  });

  it('creates a private upload bucket and service-role-only database access', () => {
    expect(migration).toContain("'ml-backtest-private', 'ml-backtest-private', false");
    expect(migration).toContain('ALTER TABLE public.ml_backtest_runs ENABLE ROW LEVEL SECURITY');
    expect(migration).toContain('REVOKE ALL ON public.ml_backtest_runs FROM PUBLIC, anon, authenticated, service_role');
    expect(migration).toContain('GRANT SELECT, INSERT, UPDATE, DELETE ON public.ml_backtest_runs TO service_role');
    expect(migration).not.toMatch(/GRANT .* ON public\.ml_backtest_runs TO authenticated/i);
  });

  it('provides fenced queue, update and cancellation RPCs exactly once', () => {
    for (const name of [
      'enqueue_ml_backtest_run',
      'claim_ml_backtest_run',
      'update_ml_backtest_run',
      'request_ml_backtest_cancel',
    ]) {
      expect(migration.split(`CREATE FUNCTION public.${name}`).length - 1).toBe(1);
      expect(migration).toContain(`REVOKE ALL ON FUNCTION public.${name}`);
      expect(migration).toContain(`GRANT EXECUTE ON FUNCTION public.${name}`);
    }
  });

  it('bounds uploads, result size, active jobs and worker leases', () => {
    expect(migration).toContain('upload_bytes BETWEEN 1 AND 104857600');
    expect(migration).toContain('octet_length(p_result::text) > 10485760');
    expect(migration).toContain("status IN ('queued', 'running')) >= 2");
    expect(migration).toContain('pg_advisory_xact_lock(hashtextextended(p_created_by::text, 0))');
    expect(migration).toContain('p_lease_ms NOT BETWEEN 10000 AND 300000');
    expect(migration).toContain('FOR UPDATE SKIP LOCKED');
  });

  it('restricts stored object keys to the owner and run prefix', () => {
    expect(migration).toContain("p_created_by::text || '/' || p_id::text || '/'");
    expect(migration).toContain("p_mid_object_key <> v_prefix || 'mid.csv'");
    expect(migration).toContain("p_bid_object_key <> v_prefix || 'bid.csv'");
    expect(migration).toContain("p_ask_object_key <> v_prefix || 'ask.csv'");
  });
});
