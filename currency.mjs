export const BCEAO_USD_XOF_URL = "https://www.bceao.int/fr/cours/cours-de-reference-des-principales-devises-contre-Franc-CFA";
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTHS = new Map([
  ["janvier", 0], ["février", 1], ["fevrier", 1], ["mars", 2], ["avril", 3],
  ["mai", 4], ["juin", 5], ["juillet", 6], ["août", 7], ["aout", 7],
  ["septembre", 8], ["octobre", 9], ["novembre", 10], ["décembre", 11], ["decembre", 11],
]);

function decodeRateNumber(value) {
  const normalized = String(value || "").trim().replace(/\s/g, "").replace(",", ".");
  return /^\d+(?:\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
}

export function parseBceaoUsdXof(html) {
  if (typeof html !== "string" || html.length < 100) throw new Error("fx_source_invalid");
  const text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;|&#xA0;/gi, " ")
    .replace(/&eacute;|&#233;/gi, "é")
    .replace(/&ucirc;|&#251;/gi, "û")
    .replace(/&ocirc;|&#244;/gi, "ô")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ");
  const dateMatch = text.match(/Cours des devises du\s+(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+(\d{1,2})\s+([a-zàâçéèêëîïôûùüÿñæœ]+)\s+(\d{4})/i);
  const rateMatch = text.match(/Dollar\s+us\s+([\d.,\s]+)/i);
  const month = dateMatch ? MONTHS.get(dateMatch[2].toLocaleLowerCase("fr")) : undefined;
  const day = dateMatch ? Number(dateMatch[1]) : NaN;
  const year = dateMatch ? Number(dateMatch[3]) : NaN;
  const xofPerUsd = decodeRateNumber(rateMatch?.[1]?.trim().split(/\s+/)[0]);
  if (!Number.isInteger(year) || month === undefined || !Number.isInteger(day) || day < 1 || day > 31) throw new Error("fx_source_date_invalid");
  const publishedDate = new Date(Date.UTC(year, month, day));
  if (publishedDate.getUTCFullYear() !== year || publishedDate.getUTCMonth() !== month || publishedDate.getUTCDate() !== day) throw new Error("fx_source_date_invalid");
  const publishedAt = publishedDate.toISOString();
  if (!Number.isFinite(xofPerUsd) || xofPerUsd < 100 || xofPerUsd > 10_000) throw new Error("fx_source_rate_invalid");
  return { xofPerUsd, usdPerXof: 1 / xofPerUsd, publishedAt };
}

export function convertXofToUsd(amountXof, usdPerXof) {
  const amount = Number(amountXof);
  const rate = Number(usdPerXof);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("xof_amount_invalid");
  if (!Number.isFinite(rate) || rate <= 0 || rate >= 0.01) throw new Error("usd_xof_rate_invalid");
  return Math.round((amount * rate + Number.EPSILON) * 100) / 100;
}

export function createUsdXofRateService({ fetchImpl = globalThis.fetch, now = () => Date.now(), cacheTtlMs = 60 * 60 * 1000, maxAgeMs = 5 * DAY_MS, timeoutMs = 8_000 } = {}) {
  let cached = null;
  let cachedAt = 0;
  let inFlight = null;

  async function getCurrentExchangeRate({ force = false } = {}) {
    if (!force && cached && now() - cachedAt < cacheTtlMs) return cached;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const response = await fetchImpl(BCEAO_USD_XOF_URL, { headers: { Accept: "text/html" }, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
        if (!response?.ok) throw new Error("fx_source_http_error");
        const parsed = parseBceaoUsdXof(await response.text());
        const publishedMs = Date.parse(parsed.publishedAt);
        const ageMs = now() - publishedMs;
        if (!Number.isFinite(publishedMs) || ageMs < -DAY_MS || ageMs > maxAgeMs) throw new Error("fx_source_stale");
        cached = { ...parsed, source: BCEAO_USD_XOF_URL, fetchedAt: new Date(now()).toISOString() };
        cachedAt = now();
        return cached;
      } catch (error) {
        if (cached && now() - Date.parse(cached.publishedAt) <= maxAgeMs) return cached;
        throw new Error("usd_xof_rate_unavailable", { cause: error });
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  return { getCurrentExchangeRate };
}
