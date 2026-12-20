(function () {
const prev = window.CC_MODULES;
window.CC_MODULES = function (C) {
"use strict";
const { h, $, fmt, api, toast, card, table, td, modal, confirmBox, field, sel, skeletons, state } = C;
const base = prev ? prev(C) : {};
const DAY = 864e5;
const THEMES = { noel: "Noël", "nouvel-an": "Nouvel An", "saint-valentin": "Saint-Valentin", aid: "Ramadan & Aïd", paques: "Pâques", independance: "Fête de l'indépendance", "black-friday": "Black Friday", perso: "Personnalisé" };

/* ---------- Démo ---------- */
const D = { campaigns: [
  { id: "c1", name: "Noël 2026", theme: "noel", pill: "Fêtes de fin d'année", title: "Noël chez Viceinté", highlight: "Deux produits, un objectif :", text: "trader avec méthode.", ctaLabel: "Voir les offres", ctaHref: "/#pricing", badge: "", startsAt: new Date(Date.now() - 5 * DAY).toISOString(), endsAt: new Date(Date.now() + 9 * DAY).toISOString(), promoId: null, enabled: true, showCards: true },
  { id: "c2", name: "Nouvel An 2027", theme: "nouvel-an", pill: "Nouvel An", title: "Bonne année 2027", highlight: "", text: "Une année de trading plus lucide.", ctaLabel: "Voir les offres", ctaHref: "/#pricing", badge: "", startsAt: new Date(Date.now() + 10 * DAY).toISOString(), endsAt: new Date(Date.now() + 17 * DAY).toISOString(), promoId: null, enabled: false, showCards: true },
], promos: [{ id: "p1", code: "NOEL26" }] };
const demoCall = async (p, b) => {
  if (p === "/api/admin/v2/campaigns") return { campaigns: D.campaigns, promos: D.promos };
  if (p.endsWith("/campaigns/save")) { const c = D.campaigns.find((x) => x.id === b.id); if (c) Object.assign(c, b); else D.campaigns.push({ ...b, id: "c" + Date.now() }); }
  if (p.endsWith("/campaigns/toggle")) { const c = D.campaigns.find((x) => x.id === b.id); if (c) c.enabled = !!b.enabled; }
  if (p.endsWith("/campaigns/delete")) D.campaigns = D.campaigns.filter((x) => x.id !== b.id);
  return { ok: true, demo: true };
};
async function post(path, body) {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.message || j.error || "Erreur " + r.status);
  return j;
}
const call = (p, b) => (state.demo ? demoCall(p, b) : b === undefined ? api(p) : post(p, b));
const done = (r, msg) => toast(r && r.demo ? "Démo : " + msg : msg);
const localDate = (d) => (d ? new Date(new Date(d).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
const isoDate = (v) => (v ? new Date(v).toISOString() : null);
const status = (c) => { const n = Date.now(); if (!c.enabled) return ["Désactivée", ""]; if (new Date(c.endsAt) < n) return ["Terminée", ""]; if (new Date(c.startsAt) > n) return ["Programmée", "soon"]; return ["En cours", "gold"]; };

/* [thème, nom, mois de fin, jour de fin, durée en jours] */
const PRESETS = [["noel", "Noël", 12, 26, 12], ["nouvel-an", "Nouvel An", 1, 3, 7], ["saint-valentin", "Saint-Valentin", 2, 15, 9], ["paques", "Pâques", 3, 29, 7], ["independance", "Fête de l'indépendance du Bénin", 8, 2, 8], ["black-friday", "Black Friday", 11, 30, 8], ["aid", "Ramadan & Aïd (dates à saisir)", 0, 0, 0]];
function draft(p) {
  const [theme, label, m, d, len] = p; let start = null, end = null;
  if (m) { const y = new Date().getFullYear(); end = new Date(y, m - 1, d, 23, 59); if (end < Date.now()) end = new Date(y + 1, m - 1, d, 23, 59); start = new Date(end.getTime() - len * DAY); start.setHours(0, 0, 0, 0); }
  return { name: (label + " " + (end ? end.getFullYear() : "")).trim(), theme, pill: label, title: label, highlight: "", text: "", ctaLabel: "Voir les offres", ctaHref: "/#pricing", badge: "", startsAt: start ? start.toISOString() : null, endsAt: end ? end.toISOString() : null, promoId: null, enabled: false, showCards: true };
}

/* ---------- Aperçu : le vrai rendu du site ---------- */
function loadSeasonal() {
  if (window.ViceinteSeasonal) return Promise.resolve();
  const dir = state.demo ? "../assets/" : "/assets/";
  return new Promise((ok, ko) => {
    document.head.appendChild(h("link", { rel: "stylesheet", href: dir + "seasonal-hero.css" }));
    const s = h("script", { src: dir + "seasonal-hero.js" }); s.onload = ok; s.onerror = ko; document.head.appendChild(s);
  });
}
async function preview(c) {
  try { await loadSeasonal(); } catch (e) { return toast("Aperçu indisponible : fichiers du site introuvables.", true); }
  const host = h("section");
  const layer = $("#layer"), close = () => layer.replaceChildren();
  const veil = h("div", { class: "veil", onclick: (e) => e.target === veil && close() },
    h("div", { class: "modal", style: "width:min(1100px,96vw);padding:0;overflow:hidden" }, host, h("div", { class: "row", style: "padding:14px 18px" }, h("button", { class: "btn", onclick: close }, "Fermer l'aperçu"))));
  layer.replaceChildren(veil);
  window.ViceinteSeasonal.render(host, { ...c, endsAt: c.endsAt || new Date(Date.now() + 7 * DAY).toISOString() }, { compact: true });
}

/* ---------- Formulaire ---------- */
function form(c, d, reload) {
  const f = {
    name: h("input", { value: c.name || "", maxlength: "60" }), theme: sel(Object.entries(THEMES), c.theme || "noel"),
    pill: h("input", { value: c.pill || "", maxlength: "40" }), title: h("input", { value: c.title || "", maxlength: "60" }),
    highlight: h("input", { value: c.highlight || "", maxlength: "80", placeholder: "Ex. : Offre de fin d'année :" }), text: h("input", { value: c.text || "", maxlength: "160" }),
    ctaLabel: h("input", { value: c.ctaLabel || "", maxlength: "30" }), ctaHref: h("input", { value: c.ctaHref || "/#pricing", placeholder: "/#pricing" }),
    badge: h("input", { value: c.badge || "", maxlength: "40", placeholder: "Ex. : -20 % avec le code NOEL26" }),
    startsAt: h("input", { type: "datetime-local", value: localDate(c.startsAt) }), endsAt: h("input", { type: "datetime-local", value: localDate(c.endsAt) }),
    promo: sel([["", "Aucune"], ...d.promos.map((p) => [p.id, p.code])], c.promoId || ""),
    cards: sel([["1", "Oui"], ["0", "Non"]], c.showCards === false ? "0" : "1"), enabled: sel([["0", "Désactivée"], ["1", "Activée"]], c.enabled ? "1" : "0"),
  };
  const read = () => ({ id: c.id || null, name: f.name.value.trim(), theme: f.theme.value, pill: f.pill.value.trim(), title: f.title.value.trim(), highlight: f.highlight.value.trim(), text: f.text.value.trim(), ctaLabel: f.ctaLabel.value.trim(), ctaHref: f.ctaHref.value.trim(), badge: f.badge.value.trim(), startsAt: isoDate(f.startsAt.value), endsAt: isoDate(f.endsAt.value), promoId: f.promo.value || null, showCards: f.cards.value === "1", enabled: f.enabled.value === "1" });
  const close = modal([h("h2", {}, c.id ? "Modifier la campagne" : "Nouvelle campagne"),
    h("div", { class: "banner" }, "Une réduction annoncée doit être réellement appliquée : liez une promotion du catalogue. Le prix affiché au client vient toujours du serveur."),
    field("Nom interne", f.name), field("Thème de la fête", f.theme), field("Pastille", f.pill), field("Grand titre", f.title), field("Phrase d'accroche (en doré)", f.highlight), field("Texte", f.text),
    field("Texte du bouton", f.ctaLabel), field("Lien du bouton (/page, #ancre ou https://…)", f.ctaHref), field("Badge (optionnel)", f.badge),
    field("Début", f.startsAt), field("Fin", f.endsAt), field("Promotion liée", f.promo), field("Afficher les deux cartes produits", f.cards), field("Statut", f.enabled),
    h("div", { class: "row" },
      h("button", { class: "btn gold", onclick: async () => {
        const b = read();
        if (!b.name || !b.title) return toast("Donnez un nom et un grand titre.", true);
        if (b.enabled && (!b.startsAt || !b.endsAt)) return toast("Renseignez le début et la fin pour activer.", true);
        if (b.startsAt && b.endsAt && new Date(b.endsAt) <= new Date(b.startsAt)) return toast("La fin doit être après le début.", true);
        try { const r = await call("/api/admin/v2/campaigns/save", b); done(r, "Campagne enregistrée"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer"),
      h("button", { class: "btn", onclick: () => preview(read()) }, "Aperçu"),
      h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

/* ---------- Vue principale ---------- */
async function campaigns(m) {
  skeletons(m);
  const d = await call("/api/admin/v2/campaigns"); m.replaceChildren();
  const reload = () => { m.replaceChildren(); campaigns(m); };
  m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, "Site"), h("h1", {}, "Fêtes & campagnes"), h("p", { class: "sub" }, "Chaque fête a son thème visuel. La campagne s'affiche et disparaît toute seule aux dates choisies.")));
  m.append(card("Créer à partir d'une fête", h("p", { class: "sub", style: "margin-bottom:12px" }, "La campagne est créée désactivée : vous la relisez, vous regardez l'aperçu, puis vous l'activez."),
    h("div", { class: "row" }, PRESETS.map((p) => h("button", { class: "chip", onclick: () => form(draft(p), d, reload) }, p[1])))));
  m.append(card("Campagnes", h("div", { class: "row", style: "margin-bottom:12px" }, h("button", { class: "btn gold", onclick: () => form(draft(["perso", "Nouvelle campagne", 0, 0, 0]), d, reload) }, "+ Nouvelle campagne")),
    table(["Campagne", "Thème", "Période", "Promotion", "État", ""], d.campaigns.map((c) => {
      const [lab, cls] = status(c), promo = d.promos.find((p) => p.id === c.promoId);
      const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
      return h("tr", { class: "click", onclick: () => form(c, d, reload) }, td(c.name), td(THEMES[c.theme] || c.theme), td(fmt(c.startsAt) + " → " + fmt(c.endsAt)), td(promo ? promo.code : "—"),
        h("td", {}, h("span", { class: "badge " + cls }, lab)),
        h("td", {}, h("div", { class: "row" },
          h("button", { class: "chip", onclick: stop(() => preview(c)) }, "Aperçu"),
          h("button", { class: "chip", onclick: stop(async () => { try { const r = await call("/api/admin/v2/campaigns/toggle", { id: c.id, enabled: !c.enabled }); done(r, c.enabled ? "Campagne désactivée" : "Campagne activée"); reload(); } catch (e) { toast(e.message, true); } }) }, c.enabled ? "Désactiver" : "Activer"),
          h("button", { class: "chip", onclick: stop(() => confirmBox("Supprimer la campagne", c.name, "Supprimer", async () => { const r = await call("/api/admin/v2/campaigns/delete", { id: c.id }); done(r, "Campagne supprimée"); reload(); })) }, "Supprimer"))));
    }))));
}

return Object.assign(base, { campaigns: ["Fêtes & campagnes", "Site", "✺", campaigns] });
};
})();
