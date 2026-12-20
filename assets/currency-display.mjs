let sharedRateRequest = null;
const xofFormatter = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const usdFormatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function getUsdXofRate({ force = false } = {}) {
  if (force) sharedRateRequest = null;
  if (sharedRateRequest) return sharedRateRequest;
  sharedRateRequest = (async () => {
    try {
      const response = await fetch("/api/currency/usd-xof", { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(8000) });
      if (!response.ok) return null;
      const data = await response.json();
      const usdPerXof = Number(data?.usdPerXof);
      const xofPerUsd = Number(data?.xofPerUsd);
      const publishedMs = Date.parse(data?.publishedAt || "");
      if (!data?.ok || !Number.isFinite(usdPerXof) || usdPerXof <= 0 || usdPerXof >= 0.01
        || !Number.isFinite(xofPerUsd) || xofPerUsd < 100 || xofPerUsd > 10_000
        || !Number.isFinite(publishedMs) || !data?.source) return null;
      return { usdPerXof, xofPerUsd, source: String(data.source), publishedAt: new Date(publishedMs).toISOString(), fetchedAt: data.fetchedAt || null };
    } catch {
      return null;
    }
  })();
  return sharedRateRequest;
}

export function formatXofPrice(amount) {
  const value = Number(amount);
  return Number.isFinite(value) ? `${xofFormatter.format(value)} FCFA` : "— FCFA";
}

export function formatUsdPrice(amount) {
  const value = Number(amount);
  return Number.isFinite(value) ? usdFormatter.format(value) : "— USD";
}

export function formatDualCurrencyText(amountXof, rate) {
  const xof = Number(amountXof);
  const usd = rate && Number.isFinite(xof) ? Math.round((xof * Number(rate.usdPerXof) + Number.EPSILON) * 100) / 100 : null;
  return {
    xof: formatXofPrice(xof),
    usd,
    usdText: usd === null ? "Équivalent indicatif en USD temporairement indisponible" : `Équivalent indicatif en USD : ≈ ${formatUsdPrice(usd)}`,
  };
}

export function renderDualCurrencyPrice(node, amountXof, rate) {
  if (!node) return;
  const formatted = formatDualCurrencyText(amountXof, rate);
  const primary = document.createElement("span");
  primary.className = "currency-price-xof";
  primary.textContent = formatted.xof;
  const secondary = document.createElement("small");
  secondary.className = "currency-price-usd";
  secondary.textContent = formatted.usdText;
  node.replaceChildren(primary, secondary);
}

export function formatOrderCurrency(order, rate) {
  const xof = order?.originalAmountXof ?? (String(order?.currency || "").toUpperCase() === "XOF" ? order?.amount : null);
  if (xof === null || xof === undefined) return `${order?.amount ?? "—"} ${order?.currency || ""}`.trim();
  const commercial = formatDualCurrencyText(xof, rate).xof;
  if (order?.paymentAmountUsd !== null && order?.paymentAmountUsd !== undefined && Number.isFinite(Number(order.paymentAmountUsd)) && String(order?.paymentCurrency || "").toUpperCase() === "USD") {
    const date = order.exchangeRateTimestamp ? new Date(order.exchangeRateTimestamp).toLocaleDateString("fr-FR") : "date inconnue";
    const exchangeRate = Number(order.exchangeRate);
    const rateLabel = Number.isFinite(exchangeRate) && exchangeRate > 0 ? `${exchangeRate.toFixed(6)} USD/XOF` : "taux non enregistré";
    return `${commercial} · demandé à iKeePay : ${formatUsdPrice(order.paymentAmountUsd)} · ${rateLabel} (${date})`;
  }
  return `${commercial} · équivalent indicatif en USD non enregistré pour cette commande historique`;
}
