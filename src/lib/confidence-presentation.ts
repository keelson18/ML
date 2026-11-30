export type ConfidenceTier = 'low' | 'medium' | 'high';

export function confidencePercent(confidence: number, confidencePct?: number): number {
  const candidate = confidencePct ?? confidence * 100;
  return Number.isFinite(candidate) ? Math.min(100, Math.max(0, candidate)) : 0;
}

export function confidenceTier(percent: number): ConfidenceTier {
  return percent < 40 ? 'low' : percent <= 65 ? 'medium' : 'high';
}

export function confidenceColor(percent: number): string {
  const tier = confidenceTier(percent);
  return tier === 'high' ? 'text-success' : tier === 'medium' ? 'text-warning' : 'text-danger';
}

export function confidenceFill(percent: number): string {
  const tier = confidenceTier(percent);
  return tier === 'high' ? 'bg-success' : tier === 'medium' ? 'bg-warning' : 'bg-danger';
}
