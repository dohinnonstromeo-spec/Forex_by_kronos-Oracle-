// Prix du catalogue (prix de vente, prix barré, badge « -x % ») pour les pages qui
// n'embarquent pas payments.js, comme l'accueil. Tout est piloté depuis
// l'admin, Catalogue & Promos : aucun prix n'est écrit en dur dans la page.
(() => {
  const format = (amount, currency) => {
    try { return new Intl.NumberFormat("fr-FR", { style: "currency", currency, maximumFractionDigits: currency === "XOF" || currency === "JPY" ? 0 : 2 }).format(Number(amount)); }
    catch { return `${amount} ${currency || ""}`; }
  };
  fetch("/api/catalog", { credentials: "omit" })
    .then((response) => (response.ok ? response.json() : null))
    .then((data) => {
      if (!data || !Array.isArray(data.products)) return;
      data.products.forEach((item) => {
        const sale = Number(item.discountedAmount ?? item.amount);
        if (!(sale > 0)) return;
        const id = CSS.escape(item.id);
        document.querySelectorAll(`[data-catalog-price="${id}"]`).forEach((node) => { node.textContent = format(sale, item.currency); });
        const candidates = [Number(item.amount), Number(item.compareAt)].filter((value) => Number.isFinite(value) && value > sale);
        const was = candidates.length ? Math.max(...candidates) : 0;
        document.querySelectorAll(`[data-catalog-original="${id}"]`).forEach((node) => { node.textContent = was ? format(was, item.currency) : ""; node.hidden = !was; });
        const percent = was ? Math.round((1 - sale / was) * 100) : 0;
        document.querySelectorAll(`[data-price-badge="${id}"]`).forEach((node) => { node.textContent = percent >= 1 ? `-${percent} %` : ""; node.hidden = percent < 1; });
      });
    })
    .catch(() => {});
})();
