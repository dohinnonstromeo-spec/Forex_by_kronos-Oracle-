(function () {
"use strict";
const CUR = "XOF";
const demo = location.protocol === "file:" || /[?&]demo=1/.test(location.search);
const state = { name: "Directeur", role: demo ? "super_admin" : null, demo };

const h = (t, p = {}, ...k) => {
  const e = document.createElement(t);
  for (const [a, v] of Object.entries(p)) {
    if (a === "class") e.className = v;
    else if (a.startsWith("on")) e.addEventListener(a.slice(2), v);
    else e.setAttribute(a, v);
  }
  for (const c of k.flat()) e.append(c && c.nodeType ? c : document.createTextNode(c ?? ""));
  return e;
};
const $ = (s) => document.querySelector(s);
const fmt = (d) => (d ? new Date(d).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" }) : "—");
const money = (n) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: CUR, maximumFractionDigits: 0 }).format(Number(n) || 0);
const num = (n) => new Intl.NumberFormat("fr-FR").format(Number(n) || 0);
const usdMoney = (n) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
let currencyRatePromise = null;
const getCurrencyRate = () => {
  if (!currencyRatePromise) currencyRatePromise = fetch("/api/currency/usd-xof", { credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(8000) })
    .then((r) => r.ok ? r.json() : null).then((d) => {
      const rate = Number(d?.usdPerXof), xofPerUsd = Number(d?.xofPerUsd);
      return d?.ok && Number.isFinite(rate) && rate > 0 && rate < 0.01 && Number.isFinite(xofPerUsd) && xofPerUsd >= 100 && xofPerUsd <= 10000
        ? { usdPerXof: rate, publishedAt: d.publishedAt } : null;
    }).catch(() => null);
  return currencyRatePromise;
};
const dualMoney = (n, rate) => `${money(n)} · ${rate ? `équivalent indicatif : ≈ ${usdMoney(Math.round((Number(n) * rate.usdPerXof + Number.EPSILON) * 100) / 100)}` : "équivalent indicatif en USD temporairement indisponible"}`;
const orderMoney = (order) => {
  const xof = order?.originalAmountXof ?? (String(order?.currency || "").toUpperCase() === "XOF" ? order?.amount : null);
  if (xof === null || xof === undefined) return money(order?.amount, order?.currency || "XOF");
  const usd = Number(order?.paymentAmountUsd);
  if (String(order?.paymentCurrency || "").toUpperCase() === "USD" && Number.isFinite(usd)) {
    const rate = Number(order.exchangeRate);
    return `${money(xof)} · demandé à iKeePay : ${usdMoney(usd)} · ${Number.isFinite(rate) && rate > 0 ? `taux ${rate.toFixed(6)} USD/XOF` : "taux non enregistré"}`;
  }
  return `${money(xof)} · montant USD historique non enregistré`;
};

/* ---------- Données de démonstration (mode démo uniquement) ---------- */
const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
const DEMO = {
  "/api/admin/v2/overview": {
    members: { total: 1284, new7d: 47 }, premium: 312, revenue30d: 1840000, ordersToday: 9,
    robot: { paused: false },
    services: [{ name: "Base de données", status: "ok" }, { name: "Broker (MetaApi)", status: "warn" }, { name: "Paiements", status: "ok" }, { name: "Emails", status: "ok" }],
    series: { signups: [12, 18, 15, 22, 30, 27, 35, 31, 40, 38, 44, 41, 52, 47], revenue: [90, 120, 80, 150, 200, 170, 240, 190, 260, 230, 300, 280, 350, 330] },
    activity: [
      { at: ago(8), actor: "directeur@oracle", action: "Premium accordé", target: "ama@mail.com" },
      { at: ago(55), actor: "système", action: "Paiement confirmé", target: "Commande #4821" },
      { at: ago(190), actor: "directeur@oracle", action: "Thème activé", target: "Nuit dorée" },
    ],
  },
  "/api/admin/members": { users: [
    { name: "Ama Koffi", email: "ama@mail.com", plan: "premium", role: "user", premiumUntil: ago(-43200), lastLoginAt: ago(30) },
    { name: "Jean Dossou", email: "jean@mail.com", plan: "free", role: "user", premiumUntil: null, lastLoginAt: ago(2000) },
    { name: "Sarah Mensah", email: "sarah@mail.com", plan: "premium", role: "user", premiumUntil: ago(-12000), lastLoginAt: ago(600) },
  ] },
  "/api/admin/audit": { entries: [
    { at: ago(8), actor: "directeur@oracle", action: "grant_premium", target: "ama@mail.com", ip: "41.x.x.x" },
    { at: ago(190), actor: "directeur@oracle", action: "theme_activate", target: "Nuit dorée", ip: "41.x.x.x" },
  ] },
  "/api/admin/v2/catalog": {
    products: [
      { id: "premium_monthly", label: "Premium mensuel", description: "Accès complet aux analyses", kind: "premium_days", days: 30, amount: 3000, compareAt: 9000, currency: "XOF", active: true },
      { id: "smc_license", label: "Advanced SMC Suite — licence 2 comptes MT5", description: "", kind: "mt5_license", days: 0, amount: 19900, currency: "XOF", active: true },
    ],
    promos: [
      { id: "p1", code: "NOEL26", mode: "code", type: "percent", value: 20, products: ["smc_license"], startsAt: ago(1000), endsAt: ago(-20000), maxUses: 100, used: 14, active: true, banner: "Offre de Noël : -20 % sur la licence SMC" },
    ],
  },
};

async function api(path, body) {
  if (state.demo) return body !== undefined ? { ok: true, demo: true } : DEMO[path] || {};
  const o = { credentials: "same-origin", headers: { "content-type": "application/json" } };
  if (body !== undefined) { o.method = "POST"; o.body = JSON.stringify(body); }
  const r = await fetch(path, o);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.message || j.error || "Erreur " + r.status);
  return j;
}

/* ---------- Composants ---------- */
const toast = (m, bad) => { const t = h("div", { class: "toast" + (bad ? " bad" : "") }, m); document.body.append(t); setTimeout(() => t.remove(), 3600); };
const card = (title, ...k) => h("section", { class: "card" }, title ? h("h2", {}, title) : "", ...k);
const stat = (l, v, s, tone = "") => h("div", { class: "stat" }, h("span", {}, l), h("b", { class: tone }, v), h("em", {}, s || ""));
const table = (cols, rows) => h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, cols.map((c) => h("th", {}, c)))), h("tbody", {}, rows.length ? rows : h("tr", {}, h("td", { colspan: cols.length }, "Aucune donnée")))));
const td = (v) => h("td", {}, v ?? "—");
const skeletons = (m) => m.append(h("div", { class: "stats" }, [1, 2, 3, 4].map(() => h("div", { class: "skel" }))));
const svg = (w, hh, inner) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 " + w + " " + hh); s.setAttribute("class", "chart"); s.setAttribute("preserveAspectRatio", "none"); s.innerHTML = inner; return s; };
function line(v) {
  v = v.map(Number); const w = 360, hh = 110, mx = Math.max(...v, 1), st = w / (v.length - 1 || 1);
  const p = v.map((n, i) => (i ? "L" : "M") + (i * st).toFixed(1) + " " + (hh - 8 - (n / mx) * (hh - 24)).toFixed(1)).join("");
  return svg(w, hh, '<defs><linearGradient id="lg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--gold)" stop-opacity=".35"/><stop offset="1" stop-color="var(--gold)" stop-opacity="0"/></linearGradient></defs><path d="' + p + "L" + w + " " + hh + "L0 " + hh + 'Z" fill="url(#lg)"/><path d="' + p + '" fill="none" stroke="var(--gold)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>');
}
function bars(v) {
  v = v.map(Number); const w = 360, hh = 110, mx = Math.max(...v, 1), bw = w / v.length;
  return svg(w, hh, v.map((n, i) => { const b = Math.max(2, (n / mx) * (hh - 16)); return '<rect x="' + (i * bw + bw * 0.18).toFixed(1) + '" y="' + (hh - b).toFixed(1) + '" width="' + (bw * 0.64).toFixed(1) + '" height="' + b.toFixed(1) + '" rx="3" fill="var(--gold)" opacity="' + (0.35 + 0.65 * n / mx).toFixed(2) + '"/>'; }).join(""));
}
function modal(content) {
  const layer = $("#layer"); layer.replaceChildren();
  const close = () => layer.replaceChildren();
  const veil = h("div", { class: "veil", onclick: (e) => e.target === veil && close() }, h("div", { class: "modal", role: "dialog" }, content));
  layer.append(veil); return close;
}
function confirmBox(title, text, label, onOk) {
  const close = modal([h("h2", {}, title), h("p", { class: "sub" }, text), h("div", { class: "row", style: "margin-top:18px" },
    h("button", { class: "btn danger", onclick: async () => { close(); try { await onOk(); } catch (e) { toast(e.message, true); } } }, label),
    h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}
const act = async (path, body, okMsg) => { const r = await api(path, body); toast(r.demo ? "Démo : action simulée" : okMsg); };
const field = (label, input) => h("label", { style: "display:block;margin-bottom:12px" }, h("span", { class: "sub", style: "display:block;font-size:12px" }, label), input);
const sel = (opts, val, multi) => {
  const s = h("select", { style: "width:100%;background:var(--s1);border:1px solid var(--line);color:var(--txt);border-radius:10px;padding:10px 14px;font:inherit" }, opts.map(([v, l]) => h("option", { value: v }, l)));
  if (multi) { s.multiple = true; s.size = Math.min(Math.max(opts.length, 2), 4); [...s.options].forEach((o) => (o.selected = (val || []).includes(o.value))); } else s.value = val;
  return s;
};
const localDate = (d) => (d ? new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
const isoDate = (v) => (v ? new Date(v).toISOString() : null);

/* ---------- Vues ---------- */
async function dashboard(m) {
  skeletons(m);
  const d = await api("/api/admin/v2/overview"); m.replaceChildren();
  const role = state.role || "lecture_seule";
  const full = ["super_admin", "admin"].includes(role);
  const canMembers = full || role === "support";
  const canFinance = full || role === "finance";
  const hr = new Date().getHours();
  m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, new Date().toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" })),
    h("h1", {}, (hr < 18 ? "Bonjour" : "Bonsoir") + ", " + state.name), h("p", { class: "sub" }, "Voici l'état de votre maison.")));
  const stats = [];
  if (canMembers) stats.push(stat("Membres", num(d.members.total), "+" + d.members.new7d + " cette semaine"), stat("Abonnés premium", num(d.premium), "actifs"));
  if (canFinance) stats.push(stat("Revenus · 30 jours", money(d.revenue30d), "commandes payées"), stat("Ordres aujourd'hui", num(d.ordersToday), "confirmés"));
  if (full) stats.push(stat("Robot", d.robot.paused ? "En pause" : "Actif", "exécution des ordres", d.robot.paused ? "bad" : "ok"));
  if (stats.length) m.append(h("div", { class: "stats" }, ...stats));
  const charts = [];
  if (canMembers && d.series.signups.length) charts.push(card("Inscriptions · 14 jours", line(d.series.signups)));
  if (canFinance && d.series.revenue.length) charts.push(card("Revenus · 14 jours", bars(d.series.revenue)));
  if (charts.length) m.append(h("div", { class: "grid2" }, ...charts));
  const panels = [];
  if (d.services.length) panels.push(card("État des services", h("ul", { class: "list" }, d.services.map((s) => h("li", {}, h("span", { class: "pulse " + s.status }), s.name, h("span", { class: "t" }, s.status === "ok" ? "Opérationnel" : s.status === "warn" ? "À surveiller" : "Incident"))))));
  if (d.activity.length) panels.push(card("Activité récente", h("ul", { class: "list" }, d.activity.map((a) => h("li", {}, h("span", { class: "pulse ok" }), h("span", {}, a.action + " · " + a.target), h("span", { class: "t" }, fmt(a.at)))))));
  if (panels.length) m.append(h("div", { class: "grid2" }, ...panels));
  const actions = [];
  if (full) actions.push(h("button", { class: "btn danger", onclick: () => confirmBox("Pause d'urgence", "Toute nouvelle exécution d'ordre sera bloquée immédiatement.", "Mettre en pause", () => act("/api/admin/trading-pause", { paused: true }, "Exécution en pause")) }, "Pause d'urgence"));
  if (canMembers) actions.push(h("button", { class: "btn gold", onclick: () => (location.hash = "members") }, "Gérer un membre"));
  if (canFinance) actions.push(h("button", { class: "btn", onclick: () => (location.hash = "catalog") }, "Prix & promotions"));
  if (["super_admin", "admin", "contenu"].includes(role)) actions.push(h("button", { class: "btn", onclick: () => (location.hash = "themes") }, "Changer de thème"));
  if (actions.length) m.append(card("Actions rapides", h("div", { class: "row" }, ...actions)));
  if (!full && !canMembers && !canFinance) m.append(card("Accès limité", h("p", { class: "sub" }, "Votre tableau de bord est réduit à vos modules autorisés. Utilisez le menu pour continuer.")));
}

async function members(m) {
  skeletons(m);
  const { users } = await api("/api/admin/members"); m.replaceChildren();
  m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, "Pilotage"), h("h1", {}, "Membres"), h("p", { class: "sub" }, num(users.length) + " membres")));
  const q = h("input", { type: "search", placeholder: "Rechercher un nom ou un email…", style: "width:100%;max-width:380px;margin-bottom:14px" });
  const box = h("div");
  const open = (u) => {
    const layer = $("#layer"); const close = () => layer.replaceChildren();
    const days = h("input", { type: "number", min: "1", max: "730", value: "30", style: "width:90px" });
    layer.replaceChildren(h("div", { class: "veil", onclick: (e) => e.target.classList.contains("veil") && close() }, h("div", { class: "drawer" },
      h("p", { class: "eyebrow" }, "Fiche membre"), h("h2", {}, u.name || u.email),
      ...[["Email", u.email], ["Plan", u.plan], ["Rôle", u.role], ["Premium jusqu'au", fmt(u.premiumUntil)], ["Dernière connexion", fmt(u.lastLoginAt)]].map(([k, v]) => h("div", { class: "kv" }, h("span", {}, k), h("b", {}, v || "—"))),
      h("div", { class: "row", style: "margin-top:20px" }, days,
        h("button", { class: "btn gold", onclick: async () => { try { await act("/api/admin/grant-premium", { email: u.email, days: Number(days.value) }, "Premium accordé"); close(); } catch (e) { toast(e.message, true); } } }, "Accorder premium"),
        h("button", { class: "btn danger", onclick: () => confirmBox("Retirer le premium", u.email, "Retirer", () => act("/api/admin/revoke-premium", { email: u.email }, "Premium retiré")) }, "Retirer")),
      h("div", { class: "row", style: "margin-top:20px" }, h("button", { class: "btn", onclick: close }, "Fermer")))));
  };
  const draw = () => {
    const t = q.value.toLowerCase();
    box.replaceChildren(card("", table(["Membre", "Email", "Plan", "Premium jusqu'au", "Dernière connexion"],
      users.filter((u) => ((u.email || "") + (u.name || "")).toLowerCase().includes(t)).map((u) =>
        h("tr", { class: "click", onclick: () => open(u) }, td(u.name), td(u.email), h("td", {}, h("span", { class: "badge" + (u.plan === "premium" ? " gold" : "") }, u.plan || "free")), td(fmt(u.premiumUntil)), td(fmt(u.lastLoginAt)))))));
  };
  q.addEventListener("input", draw); draw(); m.append(q, box);
}

/* ---------- Catalogue & Promotions ---------- */
const KINDS = { premium_days: "Abonnement premium", mt5_license: "Licence MT5", pack_premium_smc: "Pack Premium + licence SMC", manual: "Livraison manuelle" };
const CURRENCIES = [["XOF", "XOF — Franc CFA (devise commerciale de référence)"], ["EUR", "EUR — Euro"], ["USD", "USD — Dollar US"]];

function productForm(p, reload, all = [], rate = null) {
  const f = {
    label: h("input", { value: p.label || "" }), description: h("input", { value: p.description || "" }),
    kind: sel(Object.entries(KINDS), p.kind || "manual"), days: h("input", { type: "number", min: "0", value: p.days ?? 30 }),
    amount: h("input", { type: "number", min: "1", value: p.amount ?? "" }),
    compareAt: h("input", { type: "number", min: "0", value: p.compareAt ?? "", placeholder: "Ex. 9000 (laisser vide = pas de prix barré)" }),
    currency: sel(CURRENCIES.some(([c]) => c === (p.currency || "XOF")) ? CURRENCIES : [...CURRENCIES, [p.currency, p.currency]], p.currency || "XOF"),
    active: sel([["1", "Actif (en vente)"], ["0", "Masqué"]], p.active === false ? "0" : "1"),
  };
  const preview = h("p", { class: "sub" });
  const drawPreview = () => {
    const sale = Number(f.amount.value), was = Number(f.compareAt.value);
    const saleText = f.currency.value === "XOF" && sale > 0 ? dualMoney(sale, rate) : (sale > 0 ? num(sale) + " " + f.currency.value : "—");
    preview.textContent = sale > 0 && was > sale
      ? "Aperçu : " + (f.currency.value === "XOF" ? dualMoney(was, rate) : num(was) + " " + f.currency.value) + " (barré) → " + saleText + "  ·  badge -" + Math.round((1 - sale / was) * 100) + " %"
      : "Aperçu : " + saleText + (f.compareAt.value && !(was > sale) ? "  ·  le prix barré doit être supérieur au prix de vente" : "");
  };
  [f.amount, f.compareAt, f.currency].forEach((x) => x.addEventListener("input", drawPreview));
  drawPreview();
  // Pack : « au lieu de » = somme des prix barrés (à défaut, des prix) de l'abonnement et de la licence en vente.
  const sumBtn = h("button", { class: "btn", type: "button", onclick: () => {
    const parts = all.filter((x) => x.active && x.id !== p.id && (x.kind === "premium_days" || x.kind === "mt5_license"));
    f.compareAt.value = parts.reduce((total, x) => total + (x.compareAt || x.amount), 0) || "";
    drawPreview();
  } }, "Calculer : somme des prix barrés (Premium + SMC)");
  const close = modal([h("h2", {}, p.id ? "Modifier le service" : "Nouveau service"),
    field("Nom", f.label), field("Description", f.description), field("Type de livraison (Pack = abonnement + licence)", f.kind), field("Durée Premium en jours (abonnement ou pack)", f.days),
    field("Prix de vente", f.amount), field("Prix barré (ancien prix, facultatif)", f.compareAt), sumBtn, preview, field("Devise", f.currency), field("Statut", f.active),
    h("div", { class: "row" },
      h("button", { class: "btn gold", onclick: async () => { try {
        await act("/api/admin/v2/catalog/product", { id: p.id || null, label: f.label.value.trim(), description: f.description.value.trim(), kind: f.kind.value, days: Number(f.days.value), amount: Number(f.amount.value), compareAt: f.compareAt.value === "" ? null : Number(f.compareAt.value), currency: f.currency.value.trim().toUpperCase(), active: f.active.value === "1" }, "Service enregistré");
        close(); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer"),
      h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

function promoForm(p, products, reload) {
  const f = {
    code: h("input", { value: p.code || "", placeholder: "NOEL26" }), mode: sel([["code", "Sur saisie d'un code"], ["auto", "Automatique (sans code)"]], p.mode || "code"),
    type: sel([["percent", "Pourcentage (%)"], ["fixed", "Montant fixe"]], p.type || "percent"), value: h("input", { type: "number", min: "1", value: p.value ?? "" }),
    products: sel(products.map((x) => [x.id, x.label]), p.products || [], true),
    startsAt: h("input", { type: "datetime-local", value: localDate(p.startsAt) }), endsAt: h("input", { type: "datetime-local", value: localDate(p.endsAt) }),
    maxUses: h("input", { type: "number", min: "0", value: p.maxUses ?? 0 }), banner: h("input", { value: p.banner || "", placeholder: "Texte d'annonce affiché sur le site (optionnel)" }),
    active: sel([["1", "Active"], ["0", "En pause"]], p.active === false ? "0" : "1"),
  };
  const close = modal([h("h2", {}, p.id ? "Modifier la promotion" : "Nouvelle promotion"),
    field("Code", f.code), field("Déclenchement", f.mode), field("Type de remise", f.type), field("Valeur", f.value),
    field("Services concernés (aucun = tous)", f.products), field("Début", f.startsAt), field("Fin", f.endsAt),
    field("Utilisations maximum (0 = illimité)", f.maxUses), field("Annonce sur le site", f.banner), field("Statut", f.active),
    h("div", { class: "row" },
      h("button", { class: "btn gold", onclick: async () => { try {
        await act("/api/admin/v2/catalog/promo", { id: p.id || null, code: f.code.value.trim().toUpperCase(), mode: f.mode.value, type: f.type.value, value: Number(f.value.value), products: [...f.products.selectedOptions].map((o) => o.value), startsAt: isoDate(f.startsAt.value), endsAt: isoDate(f.endsAt.value), maxUses: Number(f.maxUses.value), banner: f.banner.value.trim(), active: f.active.value === "1" }, "Promotion enregistrée");
        close(); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer"),
      h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

async function catalog(m) {
  skeletons(m);
  const [d, rate] = await Promise.all([api("/api/admin/v2/catalog"), getCurrencyRate()]); m.replaceChildren();
  const reload = () => { m.replaceChildren(); catalog(m); };
  const now = Date.now();
  const promoState = (p) => (!p.active ? ["En pause", ""] : p.endsAt && new Date(p.endsAt) < now ? ["Terminée", ""] : p.startsAt && new Date(p.startsAt) > now ? ["Programmée", "soon"] : ["En cours", "gold"]);
  const off = (p) => (p.type === "percent" ? "-" + p.value + " %" : "-" + num(p.value));
  m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, "Pilotage"), h("h1", {}, "Catalogue & Promotions"),
    h("p", { class: "sub" }, "Vos services, leurs prix et vos offres. Le prix final est toujours calculé par le serveur.")));
  m.append(card("Services en vente",
    h("div", { class: "row", style: "margin-bottom:12px" }, h("button", { class: "btn gold", onclick: () => productForm({}, reload, d.products, rate) }, "+ Nouveau service")),
    table(["Service", "Livraison", "Prix (barré → vente)", "Statut"], d.products.map((p) => h("tr", { class: "click", onclick: () => productForm(p, reload, d.products, rate) },
      td(p.label), td(KINDS[p.kind] || p.kind), td(p.currency === "XOF" ? `${p.compareAt ? `${dualMoney(p.compareAt, rate)} → ` : ""}${dualMoney(p.amount, rate)}` : (p.compareAt ? num(p.compareAt) + " → " : "") + num(p.amount) + " " + p.currency + (p.compareAt ? "  (-" + Math.round((1 - p.amount / p.compareAt) * 100) + " %)" : "")),
      h("td", {}, h("span", { class: "badge" + (p.active ? " gold" : "") }, p.active ? "En vente" : "Masqué")))))));
  m.append(card("Promotions",
    h("div", { class: "row", style: "margin-bottom:12px" }, h("button", { class: "btn gold", onclick: () => promoForm({}, d.products, reload) }, "+ Nouvelle promotion")),
    table(["Code", "Remise", "Période", "Utilisations", "État"], d.promos.map((p) => { const [lab, cls] = promoState(p);
      return h("tr", { class: "click", onclick: () => promoForm(p, d.products, reload) },
        td(p.mode === "auto" ? "Automatique" : p.code), td(off(p)), td(fmt(p.startsAt) + " → " + fmt(p.endsAt)),
        td(num(p.used) + (p.maxUses ? " / " + num(p.maxUses) : "")), h("td", {}, h("span", { class: "badge " + cls }, lab))); }))));
}

async function audit(m) {
  const { entries } = await api("/api/admin/audit");
  m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, "Système"), h("h1", {}, "Journal d'audit")),
    card("", table(["Date", "Admin", "Action", "Cible", "IP"], entries.map((e) => h("tr", {}, td(fmt(e.at)), td(e.actor), td(e.action), td(e.target), td(e.ip))))));
}

const THEMES = {
  "Nuit dorée": { "--bg": "#0a0907", "--s1": "#110f0b", "--s2": "#181510", "--s3": "#211d15", "--line": "rgba(216,183,101,.14)", "--txt": "#f3ede0", "--mut": "#9c927c", "--gold": "#d8b765", "--gold2": "#f1dc9f", "--tb": "rgba(10,9,7,.82)" },
  "Clair palace": { "--bg": "#f6f1e6", "--s1": "#fffdf8", "--s2": "#f3ecdc", "--s3": "#ebe2cd", "--line": "rgba(120,92,20,.2)", "--txt": "#241d0e", "--mut": "#7a6e55", "--gold": "#9a7416", "--gold2": "#7a5a0c", "--tb": "rgba(246,241,230,.85)" },
  "Émeraude": { "--bg": "#06100d", "--s1": "#0a1914", "--s2": "#10231c", "--s3": "#163027", "--line": "rgba(95,207,170,.16)", "--txt": "#e9f5ef", "--mut": "#86a396", "--gold": "#5fcf9a", "--gold2": "#a8ecd0", "--tb": "rgba(6,16,13,.82)" },
};
const applyTheme = (n) => { for (const [k, v] of Object.entries(THEMES[n] || THEMES["Nuit dorée"])) document.documentElement.style.setProperty(k, v); try { localStorage.setItem("cc-theme", n); } catch (e) {} };
function themes(m) {
  let cur = "Nuit dorée"; try { cur = localStorage.getItem("cc-theme") || cur; } catch (e) {}
  m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, "Site"), h("h1", {}, "Thèmes & apparence"),
    h("p", { class: "sub" }, "Aperçu en direct sur cet espace.")),
    h("div", { class: "themes" }, Object.entries(THEMES).map(([n, v]) => h("div", { class: "card theme" + (n === cur ? " on" : ""), onclick: () => { applyTheme(n); toast("Thème « " + n + " » appliqué"); render(); } },
      h("div", { class: "sw" }, ["--bg", "--s2", "--gold", "--txt"].map((k) => h("i", { style: "background:" + v[k] }))), h("b", {}, n), h("p", { class: "sub" }, n === cur ? "Thème actif" : "Cliquer pour prévisualiser")))));
}

const soon = (eyebrow, title, items) => (m) => m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, eyebrow), h("h1", {}, title)),
  card("Ce module sera connecté ici", h("ul", { class: "list" }, items.map((i) => h("li", {}, h("span", { class: "pulse warn" }), i, h("span", { class: "t" }, h("span", { class: "badge soon" }, "À connecter")))))));

const VIEWS = {
  dashboard: ["Tableau de bord", "Pilotage", "◆", dashboard],
  members: ["Membres", "Pilotage", "◈", members],
  catalog: ["Catalogue & Promos", "Pilotage", "◇", catalog],
  finance: ["Finance", "Pilotage", "◉", soon("Pilotage", "Finance", ["Commandes et paiements", "Revenus par période", "Remboursements"])],
  robot: ["Trading & Robot", "Exploitation", "▲", soon("Exploitation", "Trading & Robot", ["Pause d'urgence et plafonds", "Approbation auto-trade", "Ordres à statut incertain"])],
  licences: ["Licences MT5", "Exploitation", "◎", soon("Exploitation", "Licences MT5", ["Création et livraison", "Expiration et comptes liés"])],
  content: ["Contenu", "Site", "✎", soon("Site", "Contenu du site", ["Tous les textes avec aperçu", "Historique et restauration"])],
  media: ["Médias", "Site", "▣", soon("Site", "Médias", ["Bibliothèque de photos", "Image par emplacement du site"])],
  themes: ["Thèmes", "Site", "◐", themes],
  campaigns: ["Fêtes & campagnes", "Site", "✦", soon("Site", "Fêtes & campagnes", ["Thèmes de fêtes", "Promotions saisonnières"])],
  audit: ["Journal d'audit", "Système", "☰", audit],
  settings: ["Sécurité & équipe", "Système", "✦", soon("Système", "Sécurité & équipe", ["Rôles et permissions", "2FA et sessions", "Sauvegardes"])],
};

const ROLE_VIEWS = {
  super_admin: null,
  admin: ["dashboard", "members", "catalog", "advisor", "finance", "robot", "requests", "licences", "content", "media", "themes", "campaigns"],
  support: ["dashboard", "members", "licences"],
  finance: ["dashboard", "catalog", "advisor", "finance"],
  contenu: ["dashboard", "content", "media", "themes", "campaigns"],
  lecture_seule: ["dashboard"],
};
function visibleViews() {
  const allowed = Object.hasOwn(ROLE_VIEWS, state.role) ? ROLE_VIEWS[state.role] : ROLE_VIEWS.lecture_seule; // null = tout (super_admin)
  return Object.entries(VIEWS).filter(([key]) => allowed === null || allowed.includes(key));
}

/* ---------- Modules additionnels (Contenu, Médias, Thèmes du site, Finance, Licences, Robot, Sécurité) ---------- */
if (window.CC_MODULES) Object.assign(VIEWS, window.CC_MODULES({ h, $, fmt, money, num, orderMoney, getCurrencyRate, api, toast, card, table, td, modal, confirmBox, act, field, sel, skeletons, state, render: () => render(), applyTheme, THEMES }));

/* ---------- Coque : menu, barre du haut, palette, routeur ---------- */
function shell() {
  const side = $("#side"); side.replaceChildren(h("div", { class: "brand" }, "ORACLE", h("small", {}, "COMMAND CENTER")));
  let g = "";
  for (const [k, [t, grp, i]] of visibleViews()) {
    if (grp !== g) { g = grp; side.append(h("div", { class: "grp" }, grp)); }
    side.append(h("a", { href: "#" + k, "data-k": k, onclick: () => side.classList.remove("open") }, h("i", {}, i), t));
  }
  $("#top").replaceChildren(
    h("button", { class: "ico menu", "aria-label": "Menu", onclick: () => side.classList.toggle("open") }, "☰"),
    h("button", { class: "search", onclick: palette }, "⌕", h("span", {}, "Rechercher ou naviguer…"), h("kbd", {}, "Ctrl K")),
    h("div", { class: "sp" }),
    h("button", { class: "ico", "aria-label": "Notifications", onclick: () => toast("Aucune nouvelle alerte") }, "🔔", h("span", { class: "dot" })),
    h("div", { class: "avatar", title: state.name }, state.name[0]));
}
function palette() {
  const items = visibleViews().map(([k, v]) => ({ label: v[0], sub: v[1], go: () => (location.hash = k) }));
  const inp = h("input", { placeholder: "Aller à…" }); const list = h("div", { class: "pal" });
  let close;
  const draw = () => { const t = inp.value.toLowerCase(); const f = items.filter((i) => i.label.toLowerCase().includes(t));
    list.replaceChildren(...f.map((i, n) => h("button", { class: n ? "" : "sel", onclick: () => { close(); i.go(); } }, i.label, h("span", { style: "margin-left:auto;color:var(--mut)" }, i.sub))));
    list._f = f; };
  inp.addEventListener("input", draw);
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && list._f[0]) { close(); list._f[0].go(); } });
  close = modal([inp, list]); draw(); setTimeout(() => inp.focus(), 30);
}
async function render() {
  const m = $("#main");
  if (!state.role && !state.demo) { m.replaceChildren(); skeletons(m); return; }
  const allowedViews = new Map(visibleViews());
  const requested = location.hash.slice(1);
  const k = allowedViews.has(requested) ? requested : (visibleViews()[0]?.[0] || "dashboard");
  if (requested && requested !== k) { location.hash = k; return; }
  document.querySelectorAll("#side a").forEach((a) => a.classList.toggle("on", a.dataset.k === k));
  m.replaceChildren();
  if (state.demo) m.append(h("div", { class: "banner" }, "Mode démo : données fictives, aucune action réelle."));
  try { await VIEWS[k][3](m); } catch (e) { toast(e.message, true); }
  window.scrollTo(0, 0);
}
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); palette(); }
  if (e.key === "Escape") $("#layer").replaceChildren();
});
window.addEventListener("hashchange", render);
try { applyTheme(localStorage.getItem("cc-theme") || "Nuit dorée"); } catch (e) { applyTheme("Nuit dorée"); }
async function loadAdminIdentity() {
  if (state.demo) return;
  try {
    const result = await api("/api/admin/v2/me");
    const fullName = String(result.user?.name || result.user?.email || "Administrateur").trim().slice(0, 120);
    state.name = fullName.split(/\s+/)[0] || "Administrateur";
    state.role = ["super_admin", "admin", "support", "finance", "contenu", "lecture_seule"].includes(result.user?.role) ? result.user.role : "lecture_seule";
    const avatar = $("#top .avatar");
    if (avatar) { avatar.textContent = state.name.slice(0, 1); avatar.title = state.name; }
    shell();
    await render();
  } catch (error) {
    if (error.message === "admin_auth_required") location.assign("/command-center/login");
  }
}
shell(); render(); loadAdminIdentity();
})();
