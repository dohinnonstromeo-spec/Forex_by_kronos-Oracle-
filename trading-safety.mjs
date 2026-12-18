// Shared safety rules used by the live server and regression checks.
export const LIVE_PRICE_SOURCES = Object.freeze(["twelve_data", "massive", "alpha_vantage", "coinbase", "stooq", "binance", "yahoo"]);

export function isLivePriceSource(source = "") {
  return LIVE_PRICE_SOURCES.includes(source);
}

export function isUsableLivePrice(price) {
  if (typeof price?.trustworthy === "boolean") return price.trustworthy;
  return Boolean(price?.open && !price.stale && isLivePriceSource(price.source) && Number(price.reliability || 0) >= 70);
}

export function buildPricePayload(value, source, error, { open = true, stale, reliability, assetClass } = {}) {
  const live = isLivePriceSource(source);
  const isStale = stale ?? (!live || !open);
  const trust = reliability ?? (live ? 85 : 20);
  return {
    ...value, source, error, open, stale: isStale, reliability: trust,
    trustworthy: Boolean(open && !isStale && live && trust >= 70),
    ...(assetClass === undefined ? {} : { assetClass }),
    asOf: value?.asOf || new Date().toISOString(),
  };
}

export function assessAnalysisDataReliability({ livePrice = {}, technicalSnapshot = {}, multiTimeframe = [], hasChartImages = false }) {
  const blockers = [];
  let score = hasChartImages ? 76 : 62;
  if (isUsableLivePrice(livePrice)) score += 24;
  else blockers.push(Number.isFinite(Number(livePrice?.price)) ? "prix non-live, différé ou peu fiable" : "prix live absent");
  if (technicalSnapshot?.valid) score += 16;
  else blockers.push("snapshot technique faible");
  if (Number(technicalSnapshot?.bars || 0) >= 50) score += 8;
  else blockers.push(`${Number(technicalSnapshot?.bars || 0)} bougies`);
  if (technicalSnapshot?.stale) { score -= 18; blockers.push("historique différé"); }
  const usableMtf = multiTimeframe.filter((item) => item && item.trend && !/indisponible|n\/a/i.test(String(item.trend)));
  if (usableMtf.length >= 2) score += 8;
  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, grade: score >= 85 ? "A" : score >= 70 ? "B" : score >= 55 ? "C" : "D", blockers };
}

export function qualityGateLivePriceChecks({ meta = {}, quickMode = false }) {
  const hasLivePrice = Boolean(meta.liveUsable);
  return {
    prixLive: hasLivePrice,
    historique: quickMode && hasLivePrice ? true : meta.technicalSnapshot?.valid !== false,
    dangerThreshold: quickMode && hasLivePrice ? 92 : 65,
  };
}

export function validateTradeLevels({ direction, entry, sl, tp, live, liveUsable, pair = "", strategy = "", risk = "" }, helpers = {}) {
  const scalp = helpers.isScalpingStrategy || ((value = "") => /scalp|m1|m5|m15/i.test(String(value)));
  const rewardRisk = helpers.rewardRisk || ((_direction, e, stop, target) => Math.abs(target - e) / Math.abs(e - stop));
  const riskProfile = helpers.riskProfile || ((value) => ({ percent: /0\.5/.test(String(value)) ? 0.5 : /^1(\D|$)/.test(String(value)) ? 1 : 2 }));
  const executionCostBuffer = helpers.executionCostBuffer || ((instrument, style) => /XAU/i.test(instrument) ? (scalp(style) ? 0.35 : 0.8) : (scalp(style) ? 0.00008 : 0.00016));
  const inspectSuspiciousLevels = helpers.inspectSuspiciousLevels || (() => ({ risky: false, reason: "" }));
  const levelTolerance = helpers.levelTolerance || ((instrument, style) => /XAU/i.test(instrument) ? (scalp(style) ? 0.006 : 0.018) : (scalp(style) ? 0.0015 : 0.0035));
  const formatLevel = helpers.formatLevel || ((value) => String(value));
  if (![entry, sl, tp].every(Number.isFinite)) return { valid: false, score: 0, reason: "Niveaux numériques invalides." };
  const buy = direction === "ACHAT";
  if (buy && !(sl < entry && tp > entry)) return { valid: false, score: 20, reason: "Pour un achat, SL doit être sous l'entrée et TP au-dessus." };
  if (!buy && !(sl > entry && tp < entry)) return { valid: false, score: 20, reason: "Pour une vente, SL doit être au-dessus de l'entrée et TP sous l'entrée." };
  const rr = rewardRisk(direction, entry, sl, tp);
  const profile = riskProfile(risk);
  const minRr = scalp(strategy) ? 0.75 : profile.percent <= 0.5 ? 1.0 : 1.2;
  if (!Number.isFinite(rr) || rr < minRr) return { valid: false, score: 35, reason: `R/R trop faible (${Number.isFinite(rr) ? rr.toFixed(1) : "n/a"}).` };
  const riskDistance = Math.abs(entry - sl);
  const executionBuffer = executionCostBuffer(pair, strategy);
  if (riskDistance < executionBuffer * 3) return { valid: false, score: 30, reason: `SL trop serré après spread/slippage estimé (${formatLevel(riskDistance, pair)} < ${formatLevel(executionBuffer * 3, pair)}).` };
  const suspicious = inspectSuspiciousLevels({ direction, entry, sl, tp1: tp, rr, pair });
  if (suspicious.risky) return { valid: false, score: 28, reason: `Trade risqué: ${suspicious.reason}` };
  if (!Number.isFinite(live) || !liveUsable) return { valid: false, score: 30, reason: "Prix live indisponible ou non fiable: niveaux non vérifiables contre le marché réel." };
  const distance = Math.abs(entry - live) / Math.max(Math.abs(live), 1);
  const tolerance = levelTolerance(pair, strategy);
  if (distance > tolerance) return { valid: false, score: 32, reason: `Entrée trop éloignée du prix live (${(distance * 100).toFixed(2)}%, tolérance ${(tolerance * 100).toFixed(2)}%). Setup bloqué: attendre un prix plus proche.` };
  return { valid: true, score: Math.max(55, Math.min(100, Math.round(55 + rr * 12))), reason: "Niveaux cohérents avec direction, R/R et prix live." };
}
