(function () {
const prev = window.CC_MODULES;
window.CC_MODULES = function (C) {
"use strict";
const { h, fmt, num, api, toast, card, table, td, modal, confirmBox, field, sel, skeletons, state } = C;
const base = prev ? prev(C) : {};
const DAY = 864e5;
const PAIRS = ["EUR/USD", "XAU/USD", "BTC/USD", "GBP/JPY", "US500", "ETH/USD", "USD/JPY", "USD/CHF"];

/* ---------- Données de démonstration ---------- */
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const acct = (userId, userEmail, userName, approvalStatus, o = {}) => ({
  userId, userEmail, userName, approvalStatus, requestedAt: ago(5), decidedAt: ago(4), approvedUntil: null, approvedPairs: [],
  riskPercent: 0.5, dailyLossLimitPercent: 3, maxConcurrentPositions: 3, minConfidenceFloor: 70, userMinConfidence: null, maxTradesPerDay: null, minRiskReward: null,
  tradingHoursStart: null, tradingHoursEnd: null, scalpEnabled: false, userPaused: false,
  demo: { brokerConnected: true, brokerLastCheckStatus: "ok", enabled: true }, live: { brokerConnected: false, brokerLastCheckStatus: null, enabled: false, authorized: false, authorizedAt: null, authorizedBy: null }, ...o,
});
const D = {
  status: { paused: false, ordersConfirmedToday: 12, dailyCapPerUser: 10, brokerConfigured: true,
    deliveryUnknownOrders: [{ id: "ord_x1", userEmail: "jean@mail.com", pair: "XAU/USD", direction: "BUY", volume: 0.1, brokerSlot: "live", confirmedAt: ago(0.05), errorMessage: "broker_delivery_uncertain" }] },
  requests: [
    acct("u1", "ama@mail.com", "Ama Koffi", "approved", { approvedUntil: ago(-6), approvedPairs: ["XAU/USD", "EUR/USD"], live: { brokerConnected: true, brokerLastCheckStatus: "ok", enabled: true, authorized: true, authorizedAt: ago(2), authorizedBy: "directeur@oracle" } }),
    acct("u2", "jean@mail.com", "Jean Dossou", "pending"),
    acct("u3", "sarah@mail.com", "Sarah Mensah", "approved", { approvedUntil: ago(-2), approvedPairs: ["BTC/USD"], demo: { brokerConnected: false, brokerLastCheckStatus: "auth_failed", enabled: true } }),
    acct("u4", "kofi@mail.com", "Kofi A.", "revoked"),
  ],
};
const okd = { ok: true, demo: true };
const demoCall = async (p, b) => {
  if (p === "/api/admin/trading-status") return D.status;
  if (p === "/api/admin/trading-pause") { if (b.paused !== undefined) D.status.paused = !!b.paused; if (b.dailyOrderCap !== undefined) D.status.dailyCapPerUser = b.dailyOrderCap; return okd; }
  if (p === "/api/admin/auto-trade/requests") return { requests: D.requests, availablePairs: PAIRS };
  const x = D.requests.find((r) => r.userId === (b && b.userId));
  if (p.endsWith("/auto-trade/approve") && x) { Object.assign(x, { approvalStatus: "approved", approvedUntil: new Date(Date.now() + b.days * DAY).toISOString(), approvedPairs: b.pairs, riskPercent: b.riskPercent, dailyLossLimitPercent: b.dailyLossLimitPercent, maxConcurrentPositions: b.maxConcurrentPositions }); }
  if (p.endsWith("/auto-trade/reject") && x) x.approvalStatus = "rejected";
  if (p.endsWith("/auto-trade/revoke") && x) { x.approvalStatus = "revoked"; x.approvedUntil = new Date().toISOString(); }
  if (p.endsWith("/auto-trade/authorize-live") && x) { x.live.authorized = !!b.authorized; x.live.authorizedAt = b.authorized ? new Date().toISOString() : null; x.live.authorizedBy = b.authorized ? "démo" : null; }
  return okd;
};
async function post(path, body) {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.message || j.error || "Erreur " + r.status);
  return j;
}
const call = (p, b) => (state.demo ? demoCall(p, b) : b === undefined ? api(p) : post(p, b));
const done = (r, msg) => toast(r && r.demo ? "Démo : " + msg : msg);

/* ---------- Outils ---------- */
const hero = (e, t, s) => h("div", { class: "hero" }, h("p", { class: "eyebrow" }, e), h("h1", {}, t), s ? h("p", { class: "sub" }, s) : "");
const stat = (l, v, s, tone = "") => h("div", { class: "stat" }, h("span", {}, l), h("b", { class: tone }, v), h("em", {}, s || ""));
const AP = { pending: ["En attente", "soon"], approved: ["Approuvé", "gold"], rejected: ["Refusé", "bad"], revoked: ["Révoqué", "bad"] };
const expired = (x) => x.approvalStatus === "approved" && x.approvedUntil && new Date(x.approvedUntil) < Date.now();
const isActive = (x) => x.approvalStatus === "approved" && !expired(x);
const apState = (x) => (expired(x) ? ["Expiré", "bad"] : AP[x.approvalStatus] || [x.approvalStatus || "—", ""]);
const brokerBadge = (b) => b.brokerConnected
  ? (b.brokerLastCheckStatus && !/^(ok|connected)$/i.test(b.brokerLastCheckStatus) ? h("span", { class: "badge soon" }, "Contrôle : " + b.brokerLastCheckStatus) : h("span", { class: "badge gold" }, "Broker connecté"))
  : h("span", { class: "badge" }, "Broker non connecté");
const kv = (k, v) => h("div", { class: "kv" }, h("span", {}, k), h("b", {}, v === null || v === undefined || v === "" ? "—" : v));

/* ---------- Formulaires ---------- */
function approveForm(x, avail, reload) {
  const f = {
    days: h("input", { type: "number", min: "1", max: "90", value: "7" }),
    pairs: sel(avail.map((p) => [p, p]), x.approvedPairs || [], true),
    risk: h("input", { type: "number", min: "0.1", max: "3", step: "0.1", value: x.riskPercent ?? 0.5 }),
    loss: h("input", { type: "number", min: "1", max: "10", step: "0.5", value: x.dailyLossLimitPercent ?? 3 }),
    pos: h("input", { type: "number", min: "1", max: "20", value: x.maxConcurrentPositions ?? 3 }),
    floor: h("input", { type: "number", min: "60", max: "95", value: x.minConfidenceFloor ?? "", placeholder: "Par défaut du serveur" }),
    trades: h("input", { type: "number", min: "0", max: "100", value: x.maxTradesPerDay ?? 0 }),
    rr: h("input", { type: "number", min: "0", max: "10", step: "0.1", value: x.minRiskReward ?? 0 }),
    h1: h("input", { type: "time", value: x.tradingHoursStart || "" }), h2: h("input", { type: "time", value: x.tradingHoursEnd || "" }),
  };
  f.pairs.size = Math.min(avail.length, 6);
  const close = modal([h("p", { class: "eyebrow" }, x.userEmail), h("h2", {}, isActive(x) ? "Modifier l'approbation" : "Approuver le robot"),
    h("p", { class: "sub" }, "Le robot pourra trader sur ces paires, dans ces limites, puis s'arrêtera tout seul à l'échéance. Le trading réel est une autorisation distincte."),
    field("Durée (1 à 90 jours)", f.days), field("Paires autorisées (Ctrl/Cmd + clic pour plusieurs)", f.pairs),
    field("Risque par trade en % du capital (0,1 à 3)", f.risk), field("Perte maximale par jour en % (1 à 10)", f.loss),
    field("Positions simultanées maximum (1 à 20)", f.pos), field("Confiance minimale du signal en % (60 à 95)", f.floor),
    field("Trades maximum par jour (0 = sans limite)", f.trades), field("Ratio gain/risque minimum (0 = sans minimum)", f.rr),
    field("Début de la plage horaire (optionnel)", f.h1), field("Fin de la plage horaire (optionnel)", f.h2),
    h("div", { class: "row" },
      h("button", { class: "btn gold", onclick: async () => {
        const pairs = [...f.pairs.selectedOptions].map((o) => o.value);
        if (!pairs.length) return toast("Choisissez au moins une paire.", true);
        const body = { userId: x.userId, days: Number(f.days.value), pairs, riskPercent: Number(f.risk.value), dailyLossLimitPercent: Number(f.loss.value), maxConcurrentPositions: Number(f.pos.value) };
        if (f.floor.value) body.minConfidenceFloor = Number(f.floor.value);
        if (Number(f.trades.value) > 0) body.maxTradesPerDay = Number(f.trades.value);
        if (Number(f.rr.value) > 0) body.minRiskReward = Number(f.rr.value);
        if (f.h1.value && f.h2.value) { body.tradingHoursStart = f.h1.value; body.tradingHoursEnd = f.h2.value; }
        try { const r = await call("/api/admin/auto-trade/approve", body); done(r, "Robot approuvé"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Approuver"),
      h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

function rejectForm(x, reload) {
  const reason = h("input", { maxlength: "300", placeholder: "Motif (optionnel, 300 caractères)" });
  const close = modal([h("h2", {}, "Refuser la demande"), h("p", { class: "sub" }, x.userEmail), field("Motif", reason),
    h("div", { class: "row" }, h("button", { class: "btn danger", onclick: async () => { try { const r = await call("/api/admin/auto-trade/reject", { userId: x.userId, reason: reason.value.trim() }); done(r, "Demande refusée"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Refuser"), h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

function liveForm(x, reload) {
  const word = h("input", { placeholder: "Tapez LIVE pour confirmer", autocomplete: "off" });
  const go = h("button", { class: "btn danger", disabled: "", onclick: async () => { try { const r = await call("/api/admin/auto-trade/authorize-live", { userId: x.userId, authorized: true, confirm: "LIVE" }); done(r, "Trading réel autorisé"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Autoriser le trading réel");
  word.addEventListener("input", () => (word.value.trim() === "LIVE" ? go.removeAttribute("disabled") : go.setAttribute("disabled", "")));
  const close = modal([h("p", { class: "eyebrow" }, x.userEmail), h("h2", {}, "Autoriser le trading réel"),
    h("div", { class: "banner" }, "Cette autorisation permet au robot et au membre d'engager de l'argent réel sur son compte broker. Elle se retire à tout moment, et la pause d'urgence reste disponible."),
    h("p", { class: "sub" }, "Vérifiez avant : le membre a-t-il lu l'avertissement sur les risques ? Son broker réel est-il connecté ? A-t-il fait ses preuves en démo ?"),
    field("Confirmation", word), h("div", { class: "row" }, go, h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

/* ---------- Vue principale ---------- */
async function robot(m) {
  skeletons(m);
  const [s, r] = await Promise.all([call("/api/admin/trading-status"), call("/api/admin/auto-trade/requests")]);
  m.replaceChildren();
  const canManageRobot = ["super_admin", "admin"].includes(state.role);
  const canManageLive = state.role === "super_admin";
  const reload = () => { m.replaceChildren(); robot(m); };
  const reqs = r.requests || [], avail = r.availablePairs || PAIRS;
  const active = reqs.filter(isActive);
  const brokerKo = active.filter((x) => !x.demo.brokerConnected && !x.live.brokerConnected);

  m.append(hero("Exploitation", "Trading & Robot", "Pilotez l'exécution des ordres et les comptes autorisés à trader automatiquement."));
  if (s.paused) m.append(h("div", { class: "banner", style: "color:var(--bad);border-color:rgba(232,112,122,.45);background:rgba(232,112,122,.08)" }, "L'exécution des ordres est EN PAUSE : aucun nouvel ordre ne part tant que vous ne la réactivez pas."));
  m.append(h("div", { class: "stats" },
    stat("Exécution des ordres", s.paused ? "En pause" : "Active", "décision admin", s.paused ? "bad" : "ok"),
    stat("Ordres aujourd'hui", num(s.ordersConfirmedToday), "plafond " + num(s.dailyCapPerUser) + " / membre"),
    stat("Demandes en attente", num(reqs.filter((x) => x.approvalStatus === "pending").length), "à traiter", reqs.some((x) => x.approvalStatus === "pending") ? "warn" : "ok"),
    stat("Comptes actifs", num(active.length), "approuvés en cours"),
    ...(canManageLive ? [stat("Trading réel autorisé", num(reqs.filter((x) => x.live.authorized).length), "comptes")] : []),
    stat("Brokers à vérifier", num(brokerKo.length), "comptes actifs sans broker", brokerKo.length ? "bad" : "ok")));

  const cap = h("input", { type: "number", min: "1", max: "200", value: s.dailyCapPerUser, style: "width:90px" });
  m.append(card("Contrôle d'urgence",
    h("p", { class: "sub", style: "margin-bottom:12px" }, "La pause bloque toute nouvelle exécution d'ordre, pour tous les membres, immédiatement."),
    h("div", { class: "row" },
      h("button", { class: "btn " + (s.paused ? "gold" : "danger"), onclick: () => confirmBox(s.paused ? "Réactiver l'exécution" : "Pause d'urgence", s.paused ? "Les ordres pourront de nouveau partir." : "Plus aucun nouvel ordre ne partira tant que vous ne réactivez pas.", s.paused ? "Réactiver" : "Mettre en pause", async () => { const x = await call("/api/admin/trading-pause", { paused: !s.paused }); done(x, s.paused ? "Exécution réactivée" : "Exécution en pause"); reload(); }) }, s.paused ? "Réactiver l'exécution" : "Pause d'urgence"),
      cap, h("button", { class: "btn", onclick: async () => { try { const x = await call("/api/admin/trading-pause", { dailyOrderCap: Number(cap.value) }); done(x, "Plafond enregistré"); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer le plafond"))));

  m.append(card("Ordres à livraison incertaine",
    h("p", { class: "sub", style: "margin-bottom:10px" }, "Le broker n'a pas confirmé la réception. Vérifiez la position chez le broker avant de refaire quoi que ce soit : renvoyer un ordre peut le doubler."),
    table(["Date", "Membre", "Paire", "Sens", "Volume", "Compte", "Détail"], (s.deliveryUnknownOrders || []).map((o) => h("tr", {}, td(fmt(o.confirmedAt)), td(o.userEmail), td(o.pair), td(o.direction), td(o.volume), td(o.brokerSlot), td(o.errorMessage))))));

  let flt = "all";
  const q = h("input", { type: "search", placeholder: "Rechercher un membre…", style: "width:100%;max-width:380px" });
  const chips = h("div", { class: "row", style: "margin:14px 0" });
  const box = h("div");
  const FILTERS = [["all", "Tous", () => true], ["pending", "En attente", (x) => x.approvalStatus === "pending"], ["active", "Actifs", isActive], ["live", "Réel autorisé", (x) => x.live.authorized], ["off", "Refusés / révoqués / expirés", (x) => ["rejected", "revoked"].includes(x.approvalStatus) || expired(x)]];

  const open = (x) => {
    const [lab] = apState(x);
    const close = modal([h("p", { class: "eyebrow" }, "Compte automatique"), h("h2", {}, x.userName || x.userEmail), h("p", { class: "sub" }, x.userEmail),
      kv("Approbation", lab), kv("Valable jusqu'au", fmt(x.approvedUntil)), kv("Paires", (x.approvedPairs || []).join(", ")),
      kv("Risque par trade", x.riskPercent + " %"), kv("Perte max par jour", x.dailyLossLimitPercent + " %"), kv("Positions max", x.maxConcurrentPositions),
      kv("Confiance minimale", x.minConfidenceFloor + " %" + (x.userMinConfidence ? " (le membre exige " + x.userMinConfidence + " %)" : "")),
      kv("Trades max / jour", x.maxTradesPerDay), kv("R:R minimum", x.minRiskReward), kv("Plage horaire", x.tradingHoursStart ? x.tradingHoursStart + " → " + x.tradingHoursEnd : null),
      kv("Mode scalp", x.scalpEnabled ? "Activé" : "Désactivé"), kv("Mis en pause par le membre", x.userPaused ? "Oui" : "Non"),
      h("div", { class: "kv" }, h("span", {}, "Démo"), h("b", {}, brokerBadge(x.demo), " ", x.demo.enabled ? "" : "(désactivé)")),
      ...(canManageLive ? [h("div", { class: "kv" }, h("span", {}, "Réel"), h("b", {}, brokerBadge(x.live), " ", x.live.authorized ? h("span", { class: "badge gold" }, "Autorisé" + (x.live.authorizedBy ? " par " + x.live.authorizedBy : "")) : h("span", { class: "badge" }, "Non autorisé"), " ", x.live.enabled ? h("span", { class: "badge soon" }, "Activé par le membre") : ""))] : []),
      h("div", { class: "row", style: "margin-top:18px" },
        canManageRobot ? h("button", { class: "btn gold", onclick: () => { close(); approveForm(x, avail, reload); } }, isActive(x) ? "Modifier l'approbation" : "Approuver") : "",
        canManageRobot && x.approvalStatus === "pending" ? h("button", { class: "btn danger", onclick: () => { close(); rejectForm(x, reload); } }, "Refuser") : "",
        canManageRobot && isActive(x) ? h("button", { class: "btn danger", onclick: () => confirmBox("Révoquer l'approbation", x.userEmail + " : le robot s'arrête immédiatement pour ce compte.", "Révoquer", async () => { const r2 = await call("/api/admin/auto-trade/revoke", { userId: x.userId }); done(r2, "Approbation révoquée"); reload(); }) }, "Révoquer") : "",
        !canManageLive ? "" : x.live.authorized
          ? h("button", { class: "btn danger", onclick: () => confirmBox("Retirer le trading réel", x.userEmail + " ne pourra plus engager d'argent réel (le robot comme les ordres manuels).", "Retirer l'autorisation", async () => { const r2 = await call("/api/admin/auto-trade/authorize-live", { userId: x.userId, authorized: false }); done(r2, "Autorisation réelle retirée"); reload(); }) }, "Retirer le réel")
          : h("button", { class: "btn", onclick: () => { close(); liveForm(x, reload); } }, "Autoriser le réel"),
        h("button", { class: "btn", onclick: () => close() }, "Fermer"))]);
  };

  const draw = () => {
    const t = q.value.toLowerCase(), fn = FILTERS.find((f) => f[0] === flt)[2];
    chips.replaceChildren(...FILTERS.map(([k, l]) => h("button", { class: "chip" + (k === flt ? " on" : ""), onclick: () => { flt = k; draw(); } }, l)));
    box.replaceChildren(card("", table(["Membre", "Approbation", "Jusqu'au", "Paires", "Démo", ...(canManageLive ? ["Réel"] : [])], reqs.filter((x) => fn(x) && ((x.userEmail || "") + (x.userName || "")).toLowerCase().includes(t)).map((x) => {
      const [lab, cls] = apState(x);
      return h("tr", { class: "click", onclick: () => open(x) }, td(x.userName || x.userEmail), h("td", {}, h("span", { class: "badge " + cls }, lab)), td(fmt(x.approvedUntil)), td((x.approvedPairs || []).join(", ")),
        h("td", {}, x.demo.enabled ? (x.demo.brokerConnected ? "Actif" : "Broker absent") : "Désactivé"), ...(canManageLive ? [h("td", {}, x.live.authorized ? (x.live.enabled ? "Actif" : "Autorisé") : "—")] : []));
    }))));
  };
  q.addEventListener("input", draw); draw(); m.append(q, chips, box);
}

return Object.assign(base, { robot: ["Trading & Robot", "Exploitation", "▲", robot] });
};
})();
