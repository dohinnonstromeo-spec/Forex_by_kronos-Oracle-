import { getUsdXofRate, formatOrderCurrency } from "/assets/currency-display.mjs";

// Administration des commandes et des licences MT5.
// Tout le texte venant de la base (noms, emails, WhatsApp) est inséré avec
// textContent : jamais de innerHTML, pour qu'un nom piégé ne puisse rien exécuter.
(() => {
  const tokenForm = document.querySelector("[data-licence-token-form]");
  const messageBox = document.querySelector("[data-licence-message]");
  const ordersBox = document.querySelector("[data-orders]");
  const licencesBox = document.querySelector("[data-licences]");
  const orderFilter = document.querySelector("[data-order-filter]");
  const licenceForm = document.querySelector("[data-licence-form]");
  const resetButton = document.querySelector("[data-licence-reset]");
  let token = sessionStorage.getItem("oracle_admin_token") || "";
  let licences = [];

  if (token && tokenForm?.elements?.token) tokenForm.elements.token.value = token;

  const STATUS_LABELS = { pending: "En attente", paid: "Payée", review: "À vérifier", failed: "Échouée", cancelled: "Annulée", draft: "Brouillon", delivered: "Livrée", disabled: "Désactivée" };
  const PRODUCT_LABELS = { premium_monthly: "Premium 30 jours", smc_license: "Licence SMC", pack_noel: "Pack Noël (Premium + SMC)" };

  function say(text, isError = false) {
    messageBox.textContent = text;
    messageBox.classList.toggle("is-error", isError);
  }

  async function api(path, body = null) {
    const options = { method: body ? "POST" : "GET", headers: { "X-Admin-Token": token } };
    if (body) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    try {
      const response = await fetch(path, { ...options, signal: AbortSignal.timeout(15000) });
      return await response.json();
    } catch {
      return { ok: false, error: "network", message: "Le serveur ne répond pas." };
    }
  }

  function line(parts) {
    const row = document.createElement("div");
    row.className = "dashboard-history-row";
    row.style.cssText = "display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;padding:.6rem 0;border-top:1px solid rgba(255,255,255,.1)";
    parts.forEach((part) => row.append(part));
    return row;
  }

  function text(value, strong = false) {
    const node = document.createElement(strong ? "strong" : "span");
    node.textContent = value;
    return node;
  }

  function button(label, handler) {
    const node = document.createElement("button");
    node.type = "button";
    node.textContent = label;
    node.addEventListener("click", handler);
    return node;
  }

  function formatDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" });
  }

  async function loadOrders() {
    const status = orderFilter.value;
    const [data, rate] = await Promise.all([
      api(`/api/admin/orders${status ? `?status=${encodeURIComponent(status)}` : ""}`),
      getUsdXofRate(),
    ]);
    if (!data.ok) return say(data.message || data.error || "Chargement impossible.", true);
    ordersBox.replaceChildren();
    if (!data.orders.length) ordersBox.append(text("Aucune commande."));
    data.orders.forEach((order) => {
      const parts = [
        text(order.id, true),
        text(PRODUCT_LABELS[order.product] || order.product),
        text(formatOrderCurrency(order, rate)),
        text(STATUS_LABELS[order.status] || order.status),
        text(order.userEmail || "compte inconnu"),
        text(formatDate(order.createdAt)),
      ];
      if (order.meta?.whatsapp) parts.push(text(order.meta.whatsapp));
      if (["pending", "review"].includes(order.status)) {
        parts.push(button("Valider le paiement", async () => {
          if (!window.confirm(`Confirmer que la commande ${order.id} est bien payée ?`)) return;
          const result = await api("/api/admin/orders/mark-paid", { orderId: order.id });
          say(result.ok ? "Paiement validé, accès livré." : result.message || result.error, !result.ok);
          loadOrders();
          loadLicences();
        }));
        parts.push(button("Annuler", async () => {
          const result = await api("/api/admin/orders/cancel", { orderId: order.id });
          say(result.ok ? "Commande annulée." : result.error, !result.ok);
          loadOrders();
        }));
      } else if (order.status === "paid" && !order.fulfilledAt) {
        parts.push(button("Relancer la livraison", async () => {
          const result = await api("/api/admin/orders/mark-paid", { orderId: order.id });
          say(result.ok ? "Livraison effectuée." : result.message || result.error, !result.ok);
          loadOrders();
          loadLicences();
        }));
      }
      ordersBox.append(line(parts));
    });
  }

  function fillForm(licence) {
    const els = licenceForm.elements;
    els.id.value = licence?.id || "";
    els.customerName.value = licence?.customerName || "";
    els.whatsapp.value = licence?.whatsapp || "";
    els.account1.value = licence?.account1 || "";
    els.account2.value = licence?.account2 || "";
    els.expiresOn.value = licence?.expiresOn || "";
    els.userEmail.value = licence?.userEmail || "";
    els.userEmail.disabled = Boolean(licence?.id);
    els.status.value = licence?.status || "draft";
  }

  async function downloadConfig(licence) {
    try {
      const response = await fetch(`/api/admin/mt5-licenses/config?id=${encodeURIComponent(licence.id)}`, { headers: { "X-Admin-Token": token } });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        return say(data.message || data.error || "Fichier indisponible.", true);
      }
      const blob = await response.blob();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `licence-${licence.id}.mqh`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    } catch {
      say("Le serveur ne répond pas.", true);
    }
  }

  async function loadLicences() {
    const data = await api("/api/admin/mt5-licenses");
    if (!data.ok) return say(data.message || data.error || "Chargement impossible.", true);
    licences = data.licences;
    licencesBox.replaceChildren();
    if (!licences.length) licencesBox.append(text("Aucune licence."));
    licences.forEach((licence) => {
      const accounts = [licence.account1, licence.account2].filter(Boolean).join(" / ") || "comptes à renseigner";
      const expired = licence.expiresOn && licence.expiresOn < new Date().toISOString().slice(0, 10);
      licencesBox.append(line([
        text(licence.customerName, true),
        text(STATUS_LABELS[licence.status] || licence.status),
        text(accounts),
        text(licence.expiresOn ? `expire le ${licence.expiresOn}${expired ? " (expirée)" : ""}` : "sans date"),
        text(licence.whatsapp || ""),
        button("Modifier", () => { fillForm(licence); licenceForm.scrollIntoView({ behavior: "smooth", block: "center" }); }),
        button("Fichier .mqh", () => downloadConfig(licence)),
        button("Supprimer", async () => {
          if (!window.confirm(`Supprimer la licence de ${licence.customerName} ?`)) return;
          const result = await api("/api/admin/mt5-licenses/delete", { id: licence.id });
          say(result.ok ? "Licence supprimée." : result.error, !result.ok);
          loadLicences();
        }),
      ]));
    });
  }

  tokenForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    token = tokenForm.elements.token.value.trim();
    if (token) sessionStorage.setItem("oracle_admin_token", token);
    say("Chargement…");
    Promise.all([loadOrders(), loadLicences()]).then(() => {
      if (messageBox.textContent === "Chargement…") say("");
    });
  });

  orderFilter?.addEventListener("change", loadOrders);
  resetButton?.addEventListener("click", () => fillForm(null));

  licenceForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const els = licenceForm.elements;
    const payload = {
      id: els.id.value,
      customerName: els.customerName.value,
      whatsapp: els.whatsapp.value,
      account1: els.account1.value,
      account2: els.account2.value,
      expiresOn: els.expiresOn.value,
      status: els.status.value,
      userEmail: els.userEmail.value,
    };
    const result = await api(payload.id ? "/api/admin/mt5-licenses/update" : "/api/admin/mt5-licenses", payload);
    if (!result.ok) {
      const details = result.errors ? Object.values(result.errors).join(" ") : "";
      return say(details || result.message || result.error || "Enregistrement impossible.", true);
    }
    say("Licence enregistrée.");
    fillForm(null);
    loadLicences();
  });

  if (token) {
    Promise.all([loadOrders(), loadLicences()]);
  }
})();
