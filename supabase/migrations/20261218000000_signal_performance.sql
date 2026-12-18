-- Add deterministic terminal-outcome metadata to the existing signal outcome table.
-- This migration preserves all historical outcome observations and lifecycle rows.
ALTER TABLE public.signal_outcome_evaluations
  ADD COLUMN IF NOT EXISTS terminal_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'signal_outcome_evaluations_terminal_reason_check'
      AND conrelid = 'public.signal_outcome_evaluations'::regclass
  ) THEN
    ALTER TABLE public.signal_outcome_evaluations
      ADD CONSTRAINT signal_outcome_evaluations_terminal_reason_check
      CHECK (terminal_reason IS NULL OR terminal_reason IN ('invalidation', 'target', 'horizon'));
  END IF;
END;
$$;
