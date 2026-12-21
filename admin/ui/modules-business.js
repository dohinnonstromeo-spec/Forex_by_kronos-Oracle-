(function () {
const prev = window.CC_MODULES;
window.CC_MODULES = function (C) {
"use strict";
const { h, fmt, num, orderMoney, api, toast, card, table, td, modal, confirmBox, field, sel, skeletons, state } = C;
const base = prev ? prev(C) : {};
const DAY = 864e5;

/* ---------- Données de démonstration ---------- */
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const D = {
  orders: [
    { id: "ord_a1", product: "smc_license", amount: 19900, currency: "XOF", status: "paid", provider: "ikeepay", createdAt: ago(1), paidAt: ago(1), fulfilledAt: ago(1), userEmail: "ama@mail.com", userName: "Ama Koffi", meta: {} },
    { id: "ord_a2", product: "premium_monthly", amount: 9900, currency: "XOF", status: "paid", provider: "ikeepay", createdAt: ago(3), paidAt: ago(3), fulfilledAt: ago(3), userEmail: "sarah@mail.com", userName: "Sarah Mensah", meta: {} },
    { id: "ord_a3", product: "smc_license", amount: 19900, currency: "XOF", status: "review", provider: "ikeepay", createdAt: ago(0.2), paidAt: null, fulfilledAt: null, userEmail: "jean@mail.com", userName: "Jean Dossou", meta: {} },
    { id: "ord_a4", product: "premium_monthly", amount: 9900, currency: "XOF", status: "pending", provider: "ikeepay", createdAt: ago(0.1), paidAt: null, fulfilledAt: null, userEmail: "kofi@mail.com", userName: "Kofi A.", meta: {} },
    { id: "ord_a5", product: "premium_monthly", amount: 9900, currency: "XOF", status: "cancelled", provider: "ikeepay", createdAt: ago(6), paidAt: null, fulfilledAt: null, userEmail: "lea@mail.com", userName: "Léa B.", meta: {} },
  ],
  licences: [
    { id: "lic_1", orderId: "ord_a1", userEmail: "ama@mail.com", customerName: "Ama Koffi", whatsapp: "+229 90 00 00 00", account1: "5012345", account2: "", expiresOn: new Date(Date.now() + 20 * DAY).toISOString().slice(0, 10), status: "delivered" },
    { id: "lic_2", orderId: null, userEmail: null, customerName: "Marc T.", whatsapp: "", account1: "", account2: "", expiresOn: "", status: "draft" },
  ],
};
const okd = { ok: true, demo: true };
const demoCall = async (p, b) => {
  if (p === "/api/admin/orders/webhooks") return { webhooks: [] };
  if (p.startsWith("/api/admin/orders") && b === undefined) return { orders: D.orders };
  if (p.endsWith("/orders/mark-paid")) { const o = D.orders.find((x) => x.id === b.orderId); if (o) { o.status = "paid"; o.paidAt = o.fulfilledAt = new Date().toISOString(); } return okd; }
  if (p.endsWith("/orders/cancel")) { const o = D.orders.find((x) => x.id === b.orderId); if (o) o.status = "cancelled"; return okd; }
  if (p === "/api/admin/mt5-licenses" && b === undefined) return { licences: D.licences };
  if (p === "/api/admin/mt5-licenses") { D.licences.unshift({ id: "lic_" + Date.now(), orderId: null, ...b }); return okd; }
  if (p.endsWith("/mt5-licenses/update")) { Object.assign(D.licences.find((x) => x.id === b.id) || {}, b); return okd; }
  if (p.endsWith("/mt5-licenses/delete")) { D.licences = D.licences.filter((x) => x.id !== b.id); return okd; }
  return okd;
};
async function post(path, body) {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error((j.errors ? Object.values(j.errors).join(" ") : "") || j.message || j.error || "Erreur " + r.status);
  return j;
}
const call = (p, b) => (state.demo ? demoCall(p, b) : b === undefined ? api(p) : post(p, b));
const done = (r, msg) => toast(r && r.demo ? "Démo : " + msg : msg);

/* ---------- Petits outils ---------- */
const money = (n, c) => { try { return new Intl.NumberFormat("fr-FR", { style: "currency", currency: c || "XOF", maximumFractionDigits: 0 }).format(Number(n) || 0); } catch (e) { return num(n) + " " + (c || ""); } };
const hero = (e, t, s) => h("div", { class: "hero" }, h("p", { class: "eyebrow" }, e), h("h1", {}, t), s ? h("p", { class: "sub" }, s) : "");
const stat = (l, v, s, tone = "") => h("div", { class: "stat" }, h("span", {}, l), h("b", { class: tone }, v), h("em", {}, s || ""));
function bars(v) {
  v = v.map(Number); const w = 360, hh = 110, mx = Math.max(...v, 1), bw = w / v.length;
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 " + w + " " + hh); s.setAttribute("class", "chart"); s.setAttribute("preserveAspectRatio", "none");
  s.innerHTML = v.map((n, i) => { const b = Math.max(2, (n / mx) * (hh - 16)); return '<rect x="' + (i * bw + bw * 0.18).toFixed(1) + '" y="' + (hh - b).toFixed(1) + '" width="' + (bw * 0.64).toFixed(1) + '" height="' + b.toFixed(1) + '" rx="3" fill="var(--gold)" opacity="' + (0.35 + 0.65 * n / mx).toFixed(2) + '"/>'; }).join("");
  return s;
}
const csvCell = (v) => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
function downloadBlob(blob, name) { const a = h("a", { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); }
const downloadCsv = (name, rows) => downloadBlob(new Blob(["\ufeff" + rows.map((r) => r.map(csvCell).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" }), name);

/* ---------- FINANCE ---------- */
const ST = { pending: ["En attente", "soon"], paid: ["Payée", "gold"], review: ["À vérifier", "soon"], failed: ["Échouée", "bad"], cancelled: ["Annulée", ""] };

async function finance(m) {
  skeletons(m);
  const { orders } = await call("/api/admin/orders"); m.replaceChildren();
  const reload = () => { m.replaceChildren(); finance(m); };
  const now = Date.now();
  const cur = (orders[0] && orders[0].currency) || "XOF";
  const paid = orders.filter((o) => o.status === "paid" && o.currency === cur);
  const rev30 = paid.filter((o) => o.paidAt && now - new Date(o.paidAt) < 30 * DAY).reduce((s, o) => s + o.amount, 0);
  const created30 = orders.filter((o) => now - new Date(o.createdAt) < 30 * DAY);
  const rate = created30.length ? Math.round((created30.filter((o) => o.status === "paid").length / created30.length) * 100) : 0;
  const review = orders.filter((o) => o.status === "review");
  const series = Array.from({ length: 14 }, (_, i) => { const d0 = new Date(now - (13 - i) * DAY).toDateString(); return paid.filter((o) => o.paidAt && new Date(o.paidAt).toDateString() === d0).reduce((s, o) => s + o.amount, 0); });

  m.append(hero("Pilotage", "Finance", "Calculé sur les 200 dernières commandes."));
  if (review.length) m.append(h("div", { class: "banner" }, review.length + " commande(s) à vérifier : le paiement n'a pas pu être confirmé automatiquement. Contrôlez-le chez ikeepay avant toute décision."));
  m.append(h("div", { class: "stats" },
    stat("Revenus · 30 jours", money(rev30, cur), "commandes payées"),
    stat("Commandes payées", num(orders.filter((o) => o.status === "paid").length), "au total"),
    stat("En attente", num(orders.filter((o) => o.status === "pending").length), "paiement non reçu"),
    stat("À vérifier", num(review.length), "action requise", review.length ? "warn" : "ok"),
    stat("Taux de paiement", rate + " %", "commandes des 30 jours")));
  m.append(card("Revenus · 14 jours", bars(series)));

  let st = "all";
  const q = h("input", { type: "search", placeholder: "Rechercher un email, un service ou un numéro…", style: "width:100%;max-width:380px" });
  const chips = h("div", { class: "row", style: "margin:14px 0" });
  const box = h("div");
  const filtered = () => { const t = q.value.toLowerCase(); return orders.filter((o) => (st === "all" || o.status === st) && ((o.userEmail || "") + (o.userName || "") + o.product + o.id).toLowerCase().includes(t)); };

  const detail = (o) => {
    const meta = o.meta || {};
    const rows = [["Commande", o.id], ["Client", [o.userName, o.userEmail].filter(Boolean).join(" · ") || "—"], ["Service", o.product], ["Montant", orderMoney(o)], ["Statut", (ST[o.status] || [o.status])[0]], ["Fournisseur", o.provider], ["Créée", fmt(o.createdAt)], ["Payée", fmt(o.paidAt)], ["Livrée", fmt(o.fulfilledAt)]];
    if (meta.promoCode) rows.push(["Code promo", meta.promoCode]);
    if (meta.discount) rows.push(["Remise", money(meta.discount, o.currency)]);
    const open = o.status === "pending" || o.status === "review";
    const close = modal([h("p", { class: "eyebrow" }, "Commande"), h("h2", {}, orderMoney(o)),
      ...rows.map(([k, v]) => h("div", { class: "kv" }, h("span", {}, k), h("b", {}, v || "—"))),
      open ? h("p", { class: "sub", style: "margin-top:14px" }, "« Marquer payée » active immédiatement le service chez le client. Ne l'utilisez qu'après avoir vérifié le paiement chez ikeepay.") : "",
      h("div", { class: "row", style: "margin-top:16px" },
        open ? h("button", { class: "btn gold", onclick: () => confirmBox("Marquer comme payée", "Le client recevra son service. Vérifiez d'abord le paiement chez ikeepay.", "Confirmer le paiement", async () => { const r = await call("/api/admin/orders/mark-paid", { orderId: o.id }); done(r, "Commande payée et livrée"); reload(); }) }, "Marquer payée") : "",
        open ? h("button", { class: "btn danger", onclick: () => confirmBox("Annuler la commande", o.id, "Annuler la commande", async () => { const r = await call("/api/admin/orders/cancel", { orderId: o.id }); done(r, "Commande annulée"); reload(); }) }, "Annuler") : "",
        h("button", { class: "btn", onclick: () => close() }, "Fermer"))]);
  };
  const draw = () => {
    chips.replaceChildren(...[["all", "Toutes"], ...Object.entries(ST).map(([k, v]) => [k, v[0]])].map(([k, l]) => h("button", { class: "chip" + (k === st ? " on" : ""), onclick: () => { st = k; draw(); } }, l)),
      h("button", { class: "chip", style: "margin-left:auto", onclick: () => downloadCsv("commandes.csv", [["Date", "Client", "Email", "Service", "Montant", "Devise", "Statut", "Fournisseur", "Commande"], ...filtered().map((o) => [o.createdAt, o.userName, o.userEmail, o.product, o.amount, o.currency, o.status, o.provider, o.id])]) }, "Exporter en CSV"));
    box.replaceChildren(card("", table(["Date", "Client", "Service", "Montant", "Statut", "Fournisseur"], filtered().map((o) =>
      h("tr", { class: "click", onclick: () => detail(o) }, td(fmt(o.createdAt)), td(o.userName || o.userEmail), td(o.product), td(orderMoney(o)),
        h("td", {}, h("span", { class: "badge " + (ST[o.status] || ["", ""])[1] }, (ST[o.status] || [o.status])[0])), td(o.provider))))));
  };
  q.addEventListener("input", draw); draw(); m.append(q, chips, box);

  // Journal des appels reçus d'iKeePay : sert à comprendre pourquoi une commande reste « à vérifier ».
  const hooks = h("div", { style: "margin-top:26px" });
  m.append(h("h3", { style: "margin:26px 0 6px" }, "Derniers appels webhook"),
    h("p", { class: "sub" }, "Chaque appel d'iKeePay est noté ici (corps masqué). Si la liste reste vide après un paiement, iKeePay n'appelle pas ton adresse de webhook."), hooks);
  const WH = { paid: ["Payée", "gold"], ignored_not_paid: ["Ignoré (pas un paiement réussi)", ""], invalid_token: ["Jeton refusé", "bad"], missing_reference: ["Référence introuvable dans le message", "bad"], invalid_json: ["Format non reconnu", "bad"], order_not_found: ["Commande inconnue", "bad"] };
  const whLabel = (r) => (WH[r] ? WH[r] : r.startsWith("review_") ? ["À vérifier : " + r.slice(7).replaceAll("_", " ") + " différent", "soon"] : [r, "bad"]);
  try {
    const { webhooks } = await call("/api/admin/orders/webhooks");
    hooks.replaceChildren(webhooks && webhooks.length
      ? table(["Reçu", "Résultat", "Commande", "Message reçu"], webhooks.map((w) => { const [label, tone] = whLabel(w.result); return h("tr", {}, td(fmt(w.receivedAt)), h("td", {}, h("span", { class: "badge " + tone }, label)), td(w.orderId || "—"), h("td", {}, h("code", { style: "font-size:.72rem;word-break:break-all" }, (w.body || "").slice(0, 160)))); }))
      : h("p", { class: "sub" }, "Aucun appel reçu pour l'instant."));
  } catch { hooks.replaceChildren(h("p", { class: "sub" }, "Journal indisponible.")); }
}

/* ---------- LICENCES MT5 ---------- */
const LST = { draft: ["Brouillon", "soon"], delivered: ["Livrée", "gold"], disabled: ["Désactivée", "bad"] };
const daysLeft = (d) => (d ? Math.ceil((new Date(d) - Date.now()) / DAY) : null);

async function downloadConfig(l) {
  if (state.demo) return toast("Démo : fichier de configuration simulé");
  const r = await fetch("/api/admin/mt5-licenses/config?id=" + encodeURIComponent(l.id), { credentials: "same-origin" });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.message || j.error || "Erreur " + r.status); }
  const nm = (((r.headers.get("content-disposition") || "").match(/filename="([^"]+)"/) || [])[1] || "licence.txt").replace(/[^\w.\-]+/g, "_");
  downloadBlob(await r.blob(), nm);
}

function licenceForm(l, reload) {
  const isNew = !l.id;
  const f = {
    name: h("input", { value: l.customerName || "" }), email: h("input", { type: "email", value: l.userEmail || "", placeholder: "Email du membre (optionnel)" }),
    wa: h("input", { value: l.whatsapp || "" }), a1: h("input", { value: l.account1 || "", inputmode: "numeric" }), a2: h("input", { value: l.account2 || "", inputmode: "numeric" }),
    exp: h("input", { type: "date", value: l.expiresOn || "" }), st: sel(Object.entries(LST).map(([k, v]) => [k, v[0]]), l.status || "draft"),
  };
  const plus = (d, label) => h("button", { class: "chip", onclick: () => { const b = f.exp.value && new Date(f.exp.value) > new Date() ? new Date(f.exp.value) : new Date(); b.setDate(b.getDate() + d); f.exp.value = b.toISOString().slice(0, 10); } }, label);
  const close = modal([h("h2", {}, isNew ? "Nouvelle licence" : "Licence · " + l.customerName),
    field("Nom du client", f.name), isNew ? field("Email du membre", f.email) : "", field("WhatsApp", f.wa),
    field("Compte MT5 n° 1", f.a1), field("Compte MT5 n° 2", f.a2), field("Date d'expiration", f.exp),
    h("div", { class: "row", style: "margin:-4px 0 12px" }, plus(30, "+30 j"), plus(90, "+90 j"), plus(365, "+1 an")),
    field("Statut", f.st),
    h("div", { class: "row" },
      h("button", { class: "btn gold", onclick: async () => {
        const body = { customerName: f.name.value.trim(), whatsapp: f.wa.value.trim(), account1: f.a1.value.trim(), account2: f.a2.value.trim(), expiresOn: f.exp.value, status: f.st.value };
        if (isNew) body.userEmail = f.email.value.trim(); else body.id = l.id;
        try { const r = await call(isNew ? "/api/admin/mt5-licenses" : "/api/admin/mt5-licenses/update", body); done(r, "Licence enregistrée"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer"),
      isNew ? "" : h("button", { class: "btn", onclick: async () => { try { await downloadConfig(l); } catch (e) { toast(e.message, true); } } }, "Fichier de configuration"),
      isNew ? "" : h("button", { class: "btn danger", onclick: () => confirmBox("Supprimer la licence", l.customerName + " : action définitive.", "Supprimer", async () => { const r = await call("/api/admin/mt5-licenses/delete", { id: l.id }); done(r, "Licence supprimée"); reload(); }) }, "Supprimer"),
      h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

async function licences(m) {
  skeletons(m);
  const { licences: list } = await call("/api/admin/mt5-licenses"); m.replaceChildren();
  const reload = () => { m.replaceChildren(); licences(m); };
  const live = list.filter((l) => l.status === "delivered");
  const soon = live.filter((l) => { const d = daysLeft(l.expiresOn); return d !== null && d >= 0 && d <= 30; });
  const expired = live.filter((l) => { const d = daysLeft(l.expiresOn); return d !== null && d < 0; });
  m.append(hero("Exploitation", "Licences MT5", "Créez, livrez et suivez les licences de l'indicateur."));
  m.append(h("div", { class: "stats" }, stat("Licences", num(list.length), "au total"), stat("Livrées", num(live.length), "actives"), stat("Expirent sous 30 jours", num(soon.length), "à relancer", soon.length ? "warn" : "ok"), stat("Expirées", num(expired.length), "à renouveler ou désactiver", expired.length ? "bad" : "ok"), stat("Brouillons", num(list.filter((l) => l.status === "draft").length), "à compléter")));
  const q = h("input", { type: "search", placeholder: "Rechercher un nom, un email ou un compte MT5…", style: "width:100%;max-width:380px" });
  const box = h("div");
  const draw = () => {
    const t = q.value.toLowerCase();
    box.replaceChildren(card("", table(["Client", "Email", "Comptes MT5", "Expiration", "Statut"], list.filter((l) => ((l.customerName || "") + (l.userEmail || "") + (l.account1 || "") + (l.account2 || "")).toLowerCase().includes(t)).map((l) => {
      const d = daysLeft(l.expiresOn);
      const exp = !l.expiresOn ? h("td", {}, "—") : h("td", {}, l.expiresOn + " ", d < 0 ? h("span", { class: "badge bad" }, "Expirée") : d <= 30 ? h("span", { class: "badge soon" }, "dans " + d + " j") : "");
      return h("tr", { class: "click", onclick: () => licenceForm(l, reload) }, td(l.customerName), td(l.userEmail), td([l.account1, l.account2].filter(Boolean).join(" · ")), exp,
        h("td", {}, h("span", { class: "badge " + (LST[l.status] || ["", ""])[1] }, (LST[l.status] || [l.status])[0])));
    }))));
  };
  q.addEventListener("input", draw); draw();
  m.append(h("div", { class: "row", style: "margin-bottom:14px" }, h("button", { class: "btn gold", onclick: () => licenceForm({}, reload) }, "+ Nouvelle licence"), q), box);
}

return Object.assign(base, {
  finance: ["Finance", "Pilotage", "◉", finance],
  licences: ["Licences MT5", "Exploitation", "◎", licences],
});
};
})();
