const DEFAULT_MIN_SAMPLE = 30;

export function publicStatsMinimum(rawValue) {
  const value = Number(rawValue);
  return Number.isInteger(value) && value >= 1 && value <= 10000 ? value : DEFAULT_MIN_SAMPLE;
}

export function homepagePerformancePayload(payload, minSample = DEFAULT_MIN_SAMPLE) {
  const minimum = Number.isInteger(minSample) && minSample >= 1 && minSample <= 10000 ? minSample : DEFAULT_MIN_SAMPLE;
  const closed = Number(payload?.closedAnalyses) || 0;
  if (closed < minimum) return { ok: true, publicStatsPublished: false, minimumSample: minimum };
  return {
    ok: true,
    publicStatsPublished: true,
    minimumSample: minimum,
    precision: payload.precision,
    precisionLabel: payload.precisionLabel,
    precisionConfidenceLabel: payload.precisionConfidenceLabel,
    closedAnalyses: closed,
    avgR: payload.avgR,
    equityCurve: Array.isArray(payload.equityCurve) ? payload.equityCurve : [],
    recent: Array.isArray(payload.recent) ? payload.recent : [],
    activeSignals: Number(payload.activeSignals) || 0,
  };
}
