import { getUsdXofRate, renderDualCurrencyPrice, formatDualCurrencyText } from "/assets/currency-display.mjs";

// Catalogue commercial public: le backend reste l'autorité pour les prix XOF
// et pour le taux indicatif partagé avec le checkout.
async function renderCatalogPrices() {
  const [rate, response] = await Promise.all([
    getUsdXofRate(),
    fetch("/api/catalog", { credentials: "omit", cache: "no-store" }).catch(() => null),
  ]);
  const data = response?.ok ? await response.json().catch(() => null) : null;
  if (Array.isArray(data?.products)) {
    data.products.forEach((item) => {
      const sale = Number(item.discountedAmount ?? item.amount);
      if (!(sale >= 0) || !String(item.id || "")) return;
      const id = CSS.escape(item.id);
      document.querySelectorAll(`[data-catalog-price="${id}"]`).forEach((node) => {
        if (String(item.currency).toUpperCase() === "XOF") renderDualCurrencyPrice(node, sale, rate);
        else node.textContent = `${sale} ${item.currency || ""}`.trim();
      });
      const candidates = [Number(item.amount), Number(item.compareAt)].filter((value) => Number.isFinite(value) && value > sale);
      const was = candidates.length ? Math.max(...candidates) : 0;
      document.querySelectorAll(`[data-catalog-original="${id}"]`).forEach((node) => {
        if (was && String(item.currency).toUpperCase() === "XOF") renderDualCurrencyPrice(node, was, rate);
        else node.textContent = was ? `${was} ${item.currency || ""}`.trim() : "";
        node.hidden = !was;
      });
      const percent = was ? Math.round((1 - sale / was) * 100) : 0;
      document.querySelectorAll(`[data-price-badge="${id}"]`).forEach((node) => { node.textContent = percent >= 1 ? `-${percent} %` : ""; node.hidden = percent < 1; });
    });
  }
  document.querySelectorAll("[data-free-price-usd]").forEach((node) => {
    node.textContent = formatDualCurrencyText(0, rate).usdText;
  });
}

renderCatalogPrices();
