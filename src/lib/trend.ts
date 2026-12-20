import type { Timeframe } from './types';

export type TrendDirection = 'up' | 'down' | 'neutral' | 'unknown';
export type TrendStrength = 'strong' | 'moderate' | 'weak' | 'none' | 'unknown';
export type MarketBehaviour = 'trending' | 'ranging' | 'transition' | 'breakout' | 'volatile' | 'compression' | 'uncertain';
export type VolatilityLevel = 'low' | 'normal' | 'high' | 'extreme' | 'unknown';
export type TrendPhase = 'early' | 'developing' | 'mature' | 'exhaustion_candidate' | 'transitioning' | 'unknown';

export interface TrendComponentScore {
  score: number | null;
  weight: number;
  explanation: string;
}

export interface TrendSnapshot {
  schemaVersion: '1.0.0';
  configVersion: 'trend-ensemble-1.0.1';
  symbol: string;
  marketType?: import('./types').MarketType;
  timeframe: Timeframe;
  inputContextId: string;
  dataSource?: { provider: string; datasetId: string; fetchedAt: number };
  dataState: 'ready' | 'degraded' | 'stale' | 'failed';
  candleClosure: 'verified_closed' | 'forming' | 'unknown';
  direction: TrendDirection;
  strength: TrendStrength;
  regime: MarketBehaviour;
  volatility: VolatilityLevel;
  phase: TrendPhase;
  directionScore: number | null;
  confidence: number;
  confidenceSemantics: 'evidence_score_not_calibrated_probability';
  components: {
    structure: TrendComponentScore;
    directionalMovement: TrendComponentScore;
    movingAverage: TrendComponentScore;
    momentum: TrendComponentScore;
    persistence: TrendComponentScore;
    dataQuality: TrendComponentScore;
  };
  indicators: {
    adx?: number;
    adxSlope?: number;
    plusDI?: number;
    minusDI?: number;
    diSpread?: number;
    rsi?: number;
    efficiencyRatio?: number;
    atr?: number;
    atrToBaseline?: number;
    sma20?: number;
    sma50?: number;
    sma200?: number;
    normalizedMaSlope?: number;
  };
  lastConfirmedStructureEvent?: { type: string; pivotTime?: number; confirmationTime: number; level?: number; invalidation?: number };
  candleTime: number | null;
  asOf: string;
  reasons: string[];
  higherTimeframe: { status: 'unavailable'; reason: string } | { status: 'available'; timeframe: import('./types').Timeframe; direction: TrendDirection; strength: TrendStrength; regime: MarketBehaviour; alignmentWithPrimary: 'aligned' | 'opposed' | 'neutral' };
  multiTimeframe?: Array<
    | { timeframe: import('./types').Timeframe; status: 'unavailable'; reason: string }
    | { timeframe: import('./types').Timeframe; status: 'available'; direction: TrendDirection; strength: TrendStrength; regime: MarketBehaviour; alignmentWithPrimary: 'aligned' | 'opposed' | 'neutral' }
  >;
}

/** Centralized starting points; confidence remains an evidence score, not a probability. */
export const TREND_ENSEMBLE_CONFIG = {
  version: 'trend-ensemble-1.0.1' as const,
  minimumCandles: 50,
  periods: { fastMa: 20, mediumMa: 50, slowMa: 200, slopeBars: 10, efficiency: 20, adx: 14, atr: 14 },
  weights: { structure: 0.32, directionalMovement: 0.24, movingAverage: 0.22, momentum: 0.1, persistence: 0.12 },
  thresholds: { neutralDirection: 0.18, directional: 0.3, strongDirection: 0.62, adxTrending: 20, adxStrong: 25,
    erRange: 0.27, atrLowRatio: 0.7, atrHighRatio: 1.5, atrExtremeRatio: 2.2 },
} as const;
