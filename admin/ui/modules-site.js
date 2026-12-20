window.CC_MODULES = function (C) {
"use strict";
const { h, fmt, num, api, toast, card, table, td, modal, confirmBox, field, sel, skeletons, state, render } = C;

/* ---------- Données de démonstration (mode démo uniquement) ---------- */
const D = {
  registry: [
    { key: "home.seo.title", page: "index.html", label: "Titre de l'onglet (accueil)", richText: false },
    { key: "home.hero.title", page: "index.html", label: "Titre principal de l'accueil", richText: false },
    { key: "pricing.premium.price", page: "index.html / paiement.html", label: "Prix Premium affiché (référence FCFA modifiable)", richText: true },
    { key: "global.footer.disclaimer", page: "toutes les pages", label: "Avertissement du pied de page", richText: false },
  ],
  overrides: { "home.hero.title": "Le trading, avec élégance." },
  assets: [],
  slots: [
    { key: "home.hero", label: "Image d'accueil", page: "index.html", recommended: "1600×900", mediaId: null },
    { key: "brand.logo", label: "Logo", page: "toutes les pages", recommended: "512×512", mediaId: null },
    { key: "share.og", label: "Image de partage (réseaux sociaux)", page: "toutes les pages", recommended: "1200×630", mediaId: null },
  ],
  schema: [
    { key: "--c-bg", label: "Fond de page", type: "color", role: "bg" },
    { key: "--c-surface", label: "Cartes et blocs", type: "color", role: "surface" },
    { key: "--c-text", label: "Texte", type: "color", role: "text" },
    { key: "--c-muted", label: "Texte secondaire", type: "color", role: "muted" },
    { key: "--c-accent", label: "Couleur d'accent", type: "color", role: "accent" },
    { key: "--c-border", label: "Bordures", type: "color", role: "border" },
    { key: "--radius", label: "Arrondi des angles", type: "range", min: 0, max: 28, unit: "px", role: "radius" },
    { key: "--font", label: "Police", type: "select", role: "font", options: [["system", "Moderne (système)"], ["serif", "Élégante (serif)"], ["mono", "Technique (mono)"]] },
  ],
  themes: [
    { id: "classic", name: "Classique", builtin: true, active: true, vars: { "--c-bg": "#0b1020", "--c-surface": "#121a30", "--c-text": "#eef1f8", "--c-muted": "#9aa5c0", "--c-accent": "#6c8cff", "--c-border": "#26304d", "--radius": 14, "--font": "system" } },
    { id: "gold", name: "Nuit dorée", builtin: true, active: false, vars: { "--c-bg": "#0a0907", "--c-surface": "#181510", "--c-text": "#f3ede0", "--c-muted": "#a39a84", "--c-accent": "#d8b765", "--c-border": "#2e2819", "--radius": 10, "--font": "serif" } },
    { id: "light", name: "Clair professionnel", builtin: true, active: false, vars: { "--c-bg": "#f7f8fb", "--c-surface": "#ffffff", "--c-text": "#121826", "--c-muted": "#566079", "--c-accent": "#2459d6", "--c-border": "#dde2ee", "--radius": 12, "--font": "system" } },
  ],
};
const ok = { ok: true, demo: true };
const demoCall = async (p, b) => {
  if (p === "/api/admin/site-content/registry") return { registry: D.registry };
  if (p === "/api/site-content") return { overrides: D.overrides };
  if (p.endsWith("/site-content/set")) { D.overrides[b.key] = b.value; return ok; }
  if (p.endsWith("/site-content/reset")) { delete D.overrides[b.key]; return ok; }
  if (p === "/api/admin/v2/media") return { assets: D.assets, slots: D.slots };
  if (p.endsWith("/media/update")) { const a = D.assets.find((x) => x.id === b.id); if (a) a.alt = b.alt; return ok; }
  if (p.endsWith("/media/delete")) { D.assets = D.assets.filter((x) => x.id !== b.id); D.slots.forEach((s) => { if (s.mediaId === b.id) s.mediaId = null; }); return ok; }
  if (p.endsWith("/media/slot")) { D.slots.find((s) => s.key === b.key).mediaId = b.mediaId; return ok; }
  if (p === "/api/admin/v2/themes") return { themes: D.themes, schema: D.schema };
  if (p.endsWith("/themes/save")) { const t = D.themes.find((x) => x.id === b.id); if (t) { t.name = b.name; t.vars = b.vars; } else D.themes.push({ id: "t" + Date.now(), name: b.name, builtin: false, active: false, vars: b.vars }); return ok; }
  if (p.endsWith("/themes/activate")) { D.themes.forEach((t) => (t.active = t.id === b.id)); return ok; }
  if (p.endsWith("/themes/delete")) { D.themes = D.themes.filter((t) => t.id !== b.id); return ok; }
  return ok;
};
const call = (p, b) => (state.demo ? demoCall(p, b) : api(p, b));
const done = (res, msg) => toast(res && res.demo ? "Démo : " + msg : msg);
const hero = (e, t, s) => h("div", { class: "hero" }, h("p", { class: "eyebrow" }, e), h("h1", {}, t), s ? h("p", { class: "sub" }, s) : "");

/* ---------- CONTENU ---------- */
async function content(m) {
  skeletons(m);
  const [reg, ov] = await Promise.all([call("/api/admin/site-content/registry"), call("/api/site-content")]);
  const registry = reg.registry || [], overrides = ov.overrides || {};
  m.replaceChildren();
  m.append(hero("Site", "Contenu du site", "Un texte modifié ici remplace celui du site, sans toucher au code. « Revenir à l'original » le remet comme avant."));
  let page = "Toutes";
  const pages = ["Toutes", ...new Set(registry.map((r) => r.page))];
  const q = h("input", { type: "search", placeholder: "Rechercher un texte…", style: "width:100%;max-width:380px" });
  const chips = h("div", { class: "row", style: "margin:14px 0" });
  const box = h("div");
  const edit = (r) => {
    const ta = h("textarea", { maxlength: "5000", placeholder: r.defaultValue || "Texte d'origine du site (non modifié)" });
    ta.value = overrides[r.key] || "";
    const cnt = h("span", { class: "sub" }, "");
    const upd = () => (cnt.textContent = ta.value.length + " / 5000");
    ta.addEventListener("input", upd); upd();
    const close = modal([h("p", { class: "eyebrow" }, r.page), h("h2", {}, r.label), h("p", { class: "mono" }, r.key),
      r.richText ? h("p", { class: "sub" }, "Mise en forme simple autorisée (gras, italique, liens). Le reste est nettoyé automatiquement.") : "",
      ta, cnt,
      h("div", { class: "row", style: "margin-top:16px" },
        h("button", { class: "btn gold", onclick: async () => {
          const v = ta.value.trim();
          if (!v) return toast("Texte vide : utilisez « Revenir à l'original ».", true);
          try { const res = await call("/api/admin/site-content/set", { key: r.key, value: v }); overrides[r.key] = res.value ?? v; done(res, "Texte enregistré"); close(); draw(); } catch (e) { toast(e.message, true); } } }, "Enregistrer"),
        overrides[r.key] !== undefined ? h("button", { class: "btn danger", onclick: async () => {
          try { const res = await call("/api/admin/site-content/reset", { key: r.key }); delete overrides[r.key]; done(res, "Texte d'origine rétabli"); close(); draw(); } catch (e) { toast(e.message, true); } } }, "Revenir à l'original") : "",
        h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
  };
  const draw = () => {
    const t = q.value.toLowerCase();
    chips.replaceChildren(...pages.map((p) => h("button", { class: "chip" + (p === page ? " on" : ""), onclick: () => { page = p; draw(); } }, p)));
    const rows = registry.filter((r) => (page === "Toutes" || r.page === page) && (r.label + r.key).toLowerCase().includes(t)).map((r) =>
      h("tr", { class: "click", onclick: () => edit(r) }, td(r.label), td(r.page), h("td", { class: "mono" }, r.key),
        h("td", {}, h("span", { class: "badge" + (overrides[r.key] !== undefined ? " gold" : "") }, overrides[r.key] !== undefined ? "Modifié" : "Original"))));
    box.replaceChildren(card("", table(["Texte", "Page", "Clé", "État"], rows)));
  };
  q.addEventListener("input", draw); draw(); m.append(q, chips, box);
}

/* ---------- MÉDIAS ---------- */
const OKT = ["image/png", "image/jpeg", "image/webp", "image/avif"];
const safeUrl = (u) => (/^(\/media\/|blob:)/.test(u || "") ? u : "");
const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " Mo" : Math.max(1, Math.round(n / 1024)) + " Ko");
const thumb = (a, cls = "") => { const u = safeUrl(a && a.url); return u ? h("img", { class: "thumb " + cls, src: u, alt: a.alt || a.filename || "", loading: "lazy" }) : h("div", { class: "ph" }, a ? a.filename : "Image d'origine"); };

async function sendFile(f) {
  if (state.demo) { D.assets.push({ id: "m" + Date.now() + Math.random().toString(36).slice(2, 6), filename: f.name, mime: f.type, size: f.size, width: 0, height: 0, alt: "", url: URL.createObjectURL(f) }); return; }
  const r = await fetch("/api/admin/v2/media", { method: "POST", credentials: "same-origin", headers: { "content-type": f.type, "x-filename": encodeURIComponent(f.name) }, body: f });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.message || j.error || "Erreur " + r.status);
}

async function media(m) {
  skeletons(m);
  const d = await call("/api/admin/v2/media"); m.replaceChildren();
  const reload = () => { m.replaceChildren(); media(m); };
  m.append(hero("Site", "Médias & images", "Importez vos photos, puis choisissez celle de chaque emplacement du site."));
  const file = h("input", { type: "file", accept: OKT.join(","), multiple: "", style: "display:none" });
  const zone = h("div", { class: "drop" }, h("p", {}, "Glissez vos images ici"), h("button", { class: "btn gold", onclick: () => file.click() }, "Choisir des fichiers"), h("p", { class: "sub" }, "PNG, JPEG, WebP ou AVIF · 3 Mo maximum par image"));
  const upload = async (files) => {
    let n = 0;
    for (const f of files) {
      if (!OKT.includes(f.type)) { toast(f.name + " : format non accepté", true); continue; }
      if (f.size > 3145728) { toast(f.name + " : dépasse 3 Mo", true); continue; }
      try { await sendFile(f); n++; } catch (e) { toast(f.name + " : " + e.message, true); }
    }
    if (n) { toast(n + " image(s) ajoutée(s)"); reload(); }
  };
  file.addEventListener("change", () => upload([...file.files]));
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("over"); upload([...e.dataTransfer.files]); });
  m.append(zone, file);

  const openAsset = (a) => {
    const alt = h("input", { value: a.alt || "", placeholder: "Description de l'image (accessibilité)" });
    const close = modal([thumb(a), h("h2", { style: "margin-top:14px" }, a.filename), h("p", { class: "sub" }, kb(a.size) + (a.width ? " · " + a.width + "×" + a.height : "")),
      field("Texte alternatif", alt),
      h("div", { class: "row" },
        h("button", { class: "btn gold", onclick: async () => { try { const r = await call("/api/admin/v2/media/update", { id: a.id, alt: alt.value.trim() }); done(r, "Enregistré"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer"),
        h("button", { class: "btn danger", onclick: () => confirmBox("Supprimer l'image", a.filename + " sera supprimée définitivement (impossible si elle est utilisée par un emplacement).", "Supprimer", async () => { const r = await call("/api/admin/v2/media/delete", { id: a.id }); done(r, "Image supprimée"); reload(); }) }, "Supprimer"),
        h("button", { class: "btn", onclick: () => close() }, "Fermer"))]);
  };
  m.append(card("Bibliothèque (" + num(d.assets.length) + ")", h("div", { class: "mgrid" }, d.assets.length
    ? d.assets.map((a) => h("div", { class: "card mcard", onclick: () => openAsset(a) }, thumb(a), h("p", { class: "sub", style: "margin:8px 0 0;font-size:12px" }, a.filename + " · " + kb(a.size))))
    : h("p", { class: "sub" }, "Aucune image pour l'instant."))));

  const setSlot = async (s, id, close) => { try { const r = await call("/api/admin/v2/media/slot", { key: s.key, mediaId: id }); done(r, id ? "Image appliquée" : "Image d'origine rétablie"); close(); reload(); } catch (e) { toast(e.message, true); } };
  const pick = (s) => {
    const close = modal([h("h2", {}, s.label), h("p", { class: "sub" }, "Dimensions conseillées : " + s.recommended),
      h("div", { class: "mgrid pal", style: "margin:14px 0" }, d.assets.map((a) => h("div", { class: "card mcard" + (a.id === s.mediaId ? " on" : ""), onclick: () => setSlot(s, a.id, close) }, thumb(a)))),
      h("div", { class: "row" }, h("button", { class: "btn", onclick: () => setSlot(s, null, close) }, "Revenir à l'image d'origine"), h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
  };
  m.append(card("Emplacements du site", table(["Emplacement", "Page", "Dimensions conseillées", "Image actuelle", ""], d.slots.map((s) => {
    const cur = d.assets.find((a) => a.id === s.mediaId);
    return h("tr", {}, td(s.label), td(s.page), td(s.recommended), h("td", {}, thumb(cur || null, "sm")), h("td", {}, h("button", { class: "btn", onclick: () => pick(s) }, "Choisir")));
  }))));
}

/* ---------- THÈMES DU SITE ---------- */
const FONTS = { system: "system-ui,sans-serif", serif: "Georgia,serif", mono: "ui-monospace,Consolas,monospace" };
const lum = (hex) => { const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

function themeForm(t, schema, reload) {
  const vars = { ...t.vars };
  const name = h("input", { value: t.name || "", maxlength: "40", placeholder: "Nom du thème" });
  const pv = h("div", { class: "pv" }, h("b", {}, "Aperçu du site"), h("p", {}, "Texte secondaire pour juger la lisibilité."), h("div", { class: "pvc" }, "Carte d'exemple"), h("button", { class: "pvb" }, "Bouton d'action"));
  const warn = h("p", { class: "warn", style: "font-size:13px" });
  const paint = () => {
    const role = {};
    for (const s of schema) {
      const v = vars[s.key];
      if (s.role === "radius") pv.style.setProperty("--pv-radius", v + (s.unit || "px"));
      else if (s.role === "font") pv.style.fontFamily = FONTS[v] || FONTS.system;
      else if (s.role) { pv.style.setProperty("--pv-" + s.role, v); role[s.role] = v; }
    }
    const bad = [];
    if (role.text && role.bg && ratio(role.text, role.bg) < 4.5) bad.push("texte / fond");
    if (role.muted && role.bg && ratio(role.muted, role.bg) < 3) bad.push("texte secondaire / fond");
    if (role.accent && role.bg && ratio(role.accent, role.bg) < 3) bad.push("accent / fond");
    warn.textContent = bad.length ? "Contraste faible : " + bad.join(", ") + ". Le site pourrait être difficile à lire." : "";
  };
  const controls = schema.map((s) => {
    let inp;
    if (s.type === "color") inp = h("input", { type: "color", value: vars[s.key] });
    else if (s.type === "range") inp = h("input", { type: "range", min: String(s.min), max: String(s.max), value: String(vars[s.key]) });
    else inp = sel(s.options, vars[s.key]);
    inp.addEventListener("input", () => { vars[s.key] = s.type === "range" ? Number(inp.value) : inp.value; paint(); });
    return field(s.label, inp);
  });
  paint();
  const close = modal([h("h2", {}, t.id ? "Modifier le thème" : "Nouveau thème"), field("Nom", name), ...controls, pv, warn,
    h("div", { class: "row" },
      h("button", { class: "btn gold", onclick: async () => {
        const n = name.value.trim();
        if (!n) return toast("Donnez un nom au thème.", true);
        try { const r = await call("/api/admin/v2/themes/save", { id: t.id || null, name: n, vars }); done(r, "Thème enregistré"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer"),
      h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}

async function themes(m) {
  skeletons(m);
  const d = await call("/api/admin/v2/themes"); m.replaceChildren();
  const reload = () => { m.replaceChildren(); themes(m); };
  const roleVar = (t, role) => { const s = d.schema.find((x) => x.role === role); return s ? t.vars[s.key] : "#888888"; };
  m.append(hero("Site", "Thèmes du site", "Créez des ambiances pour votre site public et activez-en une en un clic."));
  m.append(h("div", { class: "row", style: "margin-bottom:16px" }, h("button", { class: "btn gold", onclick: () => themeForm({ name: "", vars: { ...(d.themes.find((x) => x.active) || d.themes[0]).vars } }, d.schema, reload) }, "+ Nouveau thème")));
  m.append(h("div", { class: "themes" }, d.themes.map((t) => h("div", { class: "card theme" + (t.active ? " on" : "") },
    h("div", { class: "sw" }, ["bg", "surface", "accent", "text"].map((r) => h("i", { style: "background:" + roleVar(t, r) }))),
    h("b", {}, t.name + " "), h("span", { class: "badge" + (t.active ? " gold" : "") }, t.active ? "Actif" : t.builtin ? "Intégré" : "Personnalisé"),
    h("div", { class: "row", style: "margin-top:12px" },
      t.active ? "" : h("button", { class: "btn gold", onclick: () => confirmBox("Activer « " + t.name + " »", "Ce thème sera appliqué immédiatement à tout le site public.", "Activer", async () => { const r = await call("/api/admin/v2/themes/activate", { id: t.id }); done(r, "Thème activé"); reload(); }) }, "Activer"),
      t.builtin ? "" : h("button", { class: "btn", onclick: () => themeForm(t, d.schema, reload) }, "Modifier"),
      h("button", { class: "btn", onclick: () => themeForm({ name: t.name + " (copie)", vars: t.vars }, d.schema, reload) }, "Dupliquer"),
      t.builtin || t.active ? "" : h("button", { class: "btn danger", onclick: () => confirmBox("Supprimer le thème", t.name, "Supprimer", async () => { const r = await call("/api/admin/v2/themes/delete", { id: t.id }); done(r, "Thème supprimé"); reload(); }) }, "Supprimer"))))));
  let cur = "Nuit dorée"; try { cur = localStorage.getItem("cc-theme") || cur; } catch (e) {}
  m.append(card("Apparence de cet espace d'administration", h("div", { class: "row" }, Object.keys(C.THEMES).map((n) => h("button", { class: "btn" + (n === cur ? " gold" : ""), onclick: () => { C.applyTheme(n); render(); } }, n)))));
}

return {
  content: ["Contenu", "Site", "✎", content],
  media: ["Médias", "Site", "▣", media],
  themes: ["Thèmes du site", "Site", "◐", themes],
};
};
