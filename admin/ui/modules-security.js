(function () {
const prev = window.CC_MODULES;
window.CC_MODULES = function (C) {
"use strict";
const { h, fmt, num, api, toast, card, table, td, modal, confirmBox, field, sel, skeletons, state } = C;
const base = prev ? prev(C) : {};
const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();

/* ---------- Données de démonstration ---------- */
const ROLE_LABEL = { super_admin: "Super administrateur", admin: "Administrateur", support: "Support", finance: "Finance", contenu: "Contenu", lecture_seule: "Lecture seule" };
const D = {
  me: { user: { email: "directeur@oracle.com", name: "Directeur", role: "super_admin", twoFactorEnabled: false } },
  team: {
    members: [
      { id: "a1", email: "directeur@oracle.com", name: "Directeur", role: "super_admin", suspended: false, twoFactor: false, lastLoginAt: ago(0.01) },
      { id: "a2", email: "support@oracle.com", name: "Awa (support)", role: "support", suspended: false, twoFactor: true, lastLoginAt: ago(1) },
      { id: "a3", email: "compta@oracle.com", name: "Paul (compta)", role: "finance", suspended: true, twoFactor: false, lastLoginAt: ago(40) },
    ],
    permissions: [
      { key: "membres", label: "Membres" }, { key: "finance", label: "Finance" }, { key: "licences", label: "Licences MT5" }, { key: "contenu", label: "Contenu et médias" },
      { key: "theme", label: "Thèmes du site" }, { key: "robot_pause", label: "Pause du robot" }, { key: "robot_approuver", label: "Approuver le robot" }, { key: "robot_live", label: "Trading réel" }, { key: "equipe", label: "Équipe et rôles" },
    ],
    roles: [
      { id: "super_admin", permissions: ["membres", "finance", "licences", "contenu", "theme", "robot_pause", "robot_approuver", "robot_live", "equipe"] },
      { id: "admin", permissions: ["membres", "finance", "licences", "contenu", "theme", "robot_pause", "robot_approuver"] },
      { id: "support", permissions: ["membres", "licences"] },
      { id: "finance", permissions: ["finance"] },
      { id: "contenu", permissions: ["contenu", "theme"] },
      { id: "lecture_seule", permissions: [] },
    ],
  },
  sessions: { sessions: [
    { id: "s1", device: "Chrome · Windows", ip: "41.x.x.x", createdAt: ago(0.2), lastSeenAt: ago(0), current: true },
    { id: "s2", device: "Safari · iPhone", ip: "41.x.x.x", createdAt: ago(3), lastSeenAt: ago(0.5), current: false },
  ] },
  backups: { lastOkAt: ago(0.4), backups: [
    { id: "b1", at: ago(0.4), size: 4820000, status: "ok", kind: "automatique" },
    { id: "b2", at: ago(1.4), size: 4790000, status: "ok", kind: "automatique" },
    { id: "b3", at: ago(2.4), size: 0, status: "failed", kind: "automatique" },
  ] },
};
const okd = { ok: true, demo: true };
const demoCall = async (p, b) => {
  if (p === "/api/admin/v2/me") return D.me;
  if (p === "/api/admin/v2/team") return D.team;
  if (p === "/api/admin/v2/sessions") return D.sessions;
  if (p === "/api/admin/v2/backups") return D.backups;
  if (p.endsWith("/team/invite")) { D.team.members.push({ id: "a" + Date.now(), email: b.email, name: b.email, role: b.role, suspended: false, twoFactor: false, lastLoginAt: null }); return okd; }
  if (p.endsWith("/team/role")) { D.team.members.find((x) => x.id === b.id).role = b.role; return okd; }
  if (p.endsWith("/team/suspend")) { D.team.members.find((x) => x.id === b.id).suspended = !!b.suspended; return okd; }
  if (p.endsWith("/sessions/revoke")) { D.sessions.sessions = D.sessions.sessions.filter((x) => x.id !== b.id); return okd; }
  if (p.endsWith("/sessions/revoke-others")) { D.sessions.sessions = D.sessions.sessions.filter((x) => x.current); return okd; }
  if (p.endsWith("/2fa/setup")) return { ok: true, demo: true, secret: "JBSWY3DPEHPK3PXP", otpauthUri: "otpauth://totp/Oracle:directeur?secret=JBSWY3DPEHPK3PXP&issuer=Oracle" };
  if (p.endsWith("/2fa/enable")) { D.me.user.twoFactorEnabled = true; return { ok: true, demo: true, backupCodes: ["4F7K-92QD", "A81M-C3XT", "P5ZR-7H2W", "9LVB-E6NK", "T3YC-X84J", "W2GD-M9PQ", "K6HS-1RFA", "Z7NE-B5UC", "D4QX-J8LV", "R9TM-3WYG"] }; }
  if (p.endsWith("/2fa/disable")) { D.me.user.twoFactorEnabled = false; return okd; }
  return okd;
};
async function post(path, body) {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(j.message || j.error || "Erreur " + r.status);
  return j;
}
const call = (p, b) => (state.demo ? demoCall(p, b) : b === undefined ? api(p) : post(p, b));
const safe = (p) => call(p).catch(() => null);
const done = (r, msg) => toast(r && r.demo ? "Démo : " + msg : msg);

/* ---------- Outils ---------- */
const hero = (e, t, s) => h("div", { class: "hero" }, h("p", { class: "eyebrow" }, e), h("h1", {}, t), s ? h("p", { class: "sub" }, s) : "");
const kv = (k, v) => h("div", { class: "kv" }, h("span", {}, k), h("b", {}, v === null || v === undefined || v === "" ? "—" : v));
const copy = async (t) => { try { await navigator.clipboard.writeText(t); toast("Copié"); } catch (e) { toast("Copie impossible : sélectionnez le texte à la main.", true); } };
const rl = (id) => ROLE_LABEL[id] || id;
const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + " Mo" : Math.max(1, Math.round(n / 1024)) + " Ko");

/* ---------- Mon compte ---------- */
function passwordCard(me) {
  const o = h("input", { type: "password", autocomplete: "current-password" });
  const n = h("input", { type: "password", autocomplete: "new-password" });
  const c = h("input", { type: "password", autocomplete: "new-password" });
  const list = h("ul", { class: "list" });
  const rules = [["12 caractères minimum (obligatoire)", (v) => v.length >= 12], ["Majuscule et minuscule", (v) => /[a-z]/.test(v) && /[A-Z]/.test(v)], ["Au moins un chiffre", (v) => /\d/.test(v)], ["Au moins un symbole", (v) => /[^\w\s]/.test(v)]];
  const paint = () => list.replaceChildren(...rules.map(([l, f]) => h("li", {}, h("span", { class: "pulse " + (f(n.value) ? "ok" : "") }), l)));
  n.addEventListener("input", paint); paint();
  return card("Mot de passe",
    field("Mot de passe actuel", o), field("Nouveau mot de passe", n), list, field("Confirmer le nouveau mot de passe", c),
    h("p", { class: "sub", style: "margin-bottom:12px" }, "Après le changement, vos autres sessions seront fermées. Utilisez un mot de passe unique, idéalement généré par un gestionnaire de mots de passe."),
    h("button", { class: "btn gold", onclick: async () => {
      if (n.value.length < 12) return toast("12 caractères minimum.", true);
      if (n.value !== c.value) return toast("Les deux mots de passe ne correspondent pas.", true);
      if (n.value === o.value) return toast("Choisissez un mot de passe différent de l'actuel.", true);
      try { const r = await call("/api/account/change-password", { oldPassword: o.value, newPassword: n.value }); done(r, "Mot de passe modifié"); o.value = n.value = c.value = ""; paint(); } catch (e) { toast(e.message, true); } } }, "Changer le mot de passe"));
}

function codesModal(codes, reload) {
  const text = codes.join("\n");
  const close = modal([h("h2", {}, "Codes de secours"),
    h("div", { class: "banner" }, "Affichés une seule fois. Chaque code ne sert qu'une fois si vous perdez votre téléphone. Gardez-les hors de cet ordinateur (gestionnaire de mots de passe, papier)."),
    h("div", { class: "mono", style: "display:grid;grid-template-columns:1fr 1fr;gap:6px;margin:14px 0;font-size:14px;color:var(--txt)" }, codes.map((c) => h("span", {}, c))),
    h("div", { class: "row" }, h("button", { class: "btn gold", onclick: () => copy(text) }, "Copier"),
      h("button", { class: "btn", onclick: () => { const a = h("a", { href: URL.createObjectURL(new Blob([text + "\n"], { type: "text/plain" })), download: "codes-secours-oracle.txt" }); document.body.append(a); a.click(); a.remove(); } }, "Télécharger"),
      h("button", { class: "btn", onclick: () => { close(); reload(); } }, "J'ai conservé mes codes"))]);
}

function twoFaCard(me, reload) {
  const on = me.user.twoFactorEnabled;
  const enable = async () => {
    if (on) {
      const password = h("input", { type: "password", autocomplete: "current-password" });
      const currentCode = h("input", { inputmode: "numeric", maxlength: "6", placeholder: "Code actuel à 6 chiffres", autocomplete: "one-time-code" });
      let close;
      close = modal([h("h2", {}, "Confirmer le remplacement de la 2FA"),
        h("p", { class: "sub" }, "Saisissez votre mot de passe et un code actuel pour générer une nouvelle clé."),
        field("Mot de passe actuel", password), field("Code 2FA actuel", currentCode),
        h("div", { class: "row" }, h("button", { class: "btn gold", onclick: async () => {
          try { const setup = await call("/api/admin/v2/2fa/setup", { password: password.value, currentCode: currentCode.value.trim() }); close(); openSetup(setup); }
          catch (e) { toast(e.message, true); }
        } }, "Continuer"), h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
      return;
    }
    return openSetup();

    async function openSetup(setup = null) {
    let s = setup;
    if (!s) { try { s = await call("/api/admin/v2/2fa/setup", {}); } catch (e) { return toast(e.message, true); } }
    const code = h("input", { inputmode: "numeric", maxlength: "6", placeholder: "Code à 6 chiffres", autocomplete: "one-time-code" });
    const currentPassword = on ? h("input", { type: "password", autocomplete: "current-password" }) : null;
    const currentCode = on ? h("input", { inputmode: "numeric", maxlength: "6", placeholder: "Code actuel à 6 chiffres", autocomplete: "one-time-code" }) : null;
    const uri = /^otpauth:\/\/totp\//.test(s.otpauthUri || "") ? s.otpauthUri : "";
    const close = modal([h("h2", {}, on ? "Remplacer la double authentification" : "Activer la double authentification"),
      h("p", { class: "sub" }, "1. Dans Google Authenticator, Authy ou 1Password, ajoutez un compte avec cette clé (type « basé sur le temps »)."),
      h("div", { class: "row", style: "margin:10px 0" }, h("code", { class: "mono", style: "font-size:15px;color:var(--gold2);word-break:break-all" }, s.secret), h("button", { class: "btn", onclick: () => copy(s.secret) }, "Copier")),
      uri ? h("a", { class: "btn", href: uri, style: "display:inline-block;text-decoration:none;margin-bottom:10px" }, "Ouvrir dans mon application (téléphone)") : "",
      h("p", { class: "sub" }, "2. Saisissez le code à 6 chiffres affiché par l'application."), code,
      ...(on ? [h("p", { class: "sub" }, "Confirmez aussi le mot de passe et le code 2FA actuel."), field("Mot de passe actuel", currentPassword), field("Code 2FA actuel", currentCode)] : []),
      h("div", { class: "row" }, h("button", { class: "btn gold", onclick: async () => {
        try { const r = await call("/api/admin/v2/2fa/enable", { code: code.value.trim(), ...(on ? { password: currentPassword.value, currentCode: currentCode.value.trim() } : {}) }); close(); codesModal(r.backupCodes || [], reload); } catch (e) { toast(e.message, true); } } }, on ? "Remplacer la 2FA" : "Activer"),
        h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
    }
  };
  const disable = () => {
    const pw = h("input", { type: "password", autocomplete: "current-password" }); const code = h("input", { inputmode: "numeric", maxlength: "6", placeholder: "Code à 6 chiffres" });
    const close = modal([h("h2", {}, "Désactiver la double authentification"), h("p", { class: "sub" }, "Votre compte sera moins protégé. Confirmez avec votre mot de passe et un code."), field("Mot de passe", pw), field("Code", code),
      h("div", { class: "row" }, h("button", { class: "btn danger", onclick: async () => { try { const r = await call("/api/admin/v2/2fa/disable", { password: pw.value, code: code.value.trim() }); done(r, "Double authentification désactivée"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Désactiver"), h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
  };
  return card("Double authentification",
    h("p", { class: "sub", style: "margin-bottom:12px" }, on ? "Activée : un code à usage unique est demandé à chaque connexion." : "Désactivée. Pour un espace qui pilote de l'argent réel, activez-la : un mot de passe volé ne suffira plus."),
    h("div", { class: "row" }, h("span", { class: "badge " + (on ? "gold" : "bad") }, on ? "Activée" : "Désactivée"),
      ...(on ? [h("button", { class: "btn", onclick: enable }, "Remplacer la 2FA"), h("button", { class: "btn danger", onclick: disable }, "Désactiver")]
        : [h("button", { class: "btn gold", onclick: enable }, "Activer")])));
}

/* ---------- Équipe ---------- */
function inviteForm(team, reload) {
  const email = h("input", { type: "email", placeholder: "email@exemple.com" });
  const role = sel(team.roles.filter((r) => r.id !== "super_admin").map((r) => [r.id, rl(r.id)]), "support");
  const close = modal([h("h2", {}, "Inviter un membre de l'équipe"), h("p", { class: "sub" }, "Il recevra un email avec un lien valable 48 heures pour choisir son mot de passe."), field("Email", email), field("Rôle", role),
    h("div", { class: "row" }, h("button", { class: "btn gold", onclick: async () => { try { const r = await call("/api/admin/v2/team/invite", { email: email.value.trim(), role: role.value }); done(r, "Invitation envoyée"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Envoyer l'invitation"), h("button", { class: "btn", onclick: () => close() }, "Annuler"))]);
}
function memberForm(x, team, reload) {
  const role = sel(team.roles.map((r) => [r.id, rl(r.id)]), x.role);
  const close = modal([h("p", { class: "eyebrow" }, "Membre de l'équipe"), h("h2", {}, x.name || x.email), h("p", { class: "sub" }, x.email), field("Rôle", role),
    h("div", { class: "row" },
      h("button", { class: "btn gold", onclick: async () => { try { const r = await call("/api/admin/v2/team/role", { id: x.id, role: role.value }); done(r, "Rôle modifié"); close(); reload(); } catch (e) { toast(e.message, true); } } }, "Enregistrer le rôle"),
      h("button", { class: "btn " + (x.suspended ? "" : "danger"), onclick: () => confirmBox(x.suspended ? "Réactiver l'accès" : "Suspendre l'accès", x.suspended ? x.email : x.email + " sera déconnecté immédiatement.", x.suspended ? "Réactiver" : "Suspendre", async () => { const r = await call("/api/admin/v2/team/suspend", { id: x.id, suspended: !x.suspended }); done(r, x.suspended ? "Accès réactivé" : "Accès suspendu"); reload(); }) }, x.suspended ? "Réactiver l'accès" : "Suspendre l'accès"),
      h("button", { class: "btn", onclick: () => close() }, "Fermer"))]);
}

/* ---------- Vue principale ---------- */
async function security(m) {
  skeletons(m);
  const [me, team, ses, bk] = await Promise.all([safe("/api/admin/v2/me"), safe("/api/admin/v2/team"), safe("/api/admin/v2/sessions"), safe("/api/admin/v2/backups")]);
  m.replaceChildren();
  let tab = state.secTab || "account";
  const reload = () => { m.replaceChildren(); security(m); };
  const body = h("div");
  const bar = h("div", { class: "row", style: "margin-bottom:18px" });
  const TABS = [["account", "Mon compte", !!me], ["team", "Équipe", !!team], ["sessions", "Sessions", !!ses], ["roles", "Rôles & permissions", !!team], ["backups", "Sauvegardes", !!bk]].filter((t) => t[2]);
  if (!TABS.some((t) => t[0] === tab)) tab = TABS.length ? TABS[0][0] : "account";

  const views = {
    account: () => me ? [
      card("Mon compte", kv("Email", me.user.email), kv("Nom", me.user.name), kv("Rôle", rl(me.user.role))), twoFaCard(me, reload), passwordCard(me)] : [],
    team: () => [h("div", { class: "row", style: "margin-bottom:14px" }, h("button", { class: "btn gold", onclick: () => inviteForm(team, reload) }, "+ Inviter un membre")),
      card("", table(["Membre", "Rôle", "Double authentification", "Dernière connexion", "Accès"], team.members.map((x) =>
        h("tr", { class: "click", onclick: () => memberForm(x, team, reload) }, td(x.name || x.email), h("td", {}, h("span", { class: "badge gold" }, rl(x.role))),
          h("td", {}, h("span", { class: "badge " + (x.twoFactor ? "gold" : "soon") }, x.twoFactor ? "Activée" : "Non activée")), td(fmt(x.lastLoginAt)),
          h("td", {}, h("span", { class: "badge " + (x.suspended ? "bad" : "") }, x.suspended ? "Suspendu" : "Actif"))))))],
    sessions: () => [h("div", { class: "row", style: "margin-bottom:14px" }, h("button", { class: "btn danger", onclick: () => confirmBox("Fermer les autres sessions", "Tous vos autres appareils seront déconnectés.", "Fermer les autres sessions", async () => { const r = await call("/api/admin/v2/sessions/revoke-others", {}); done(r, "Autres sessions fermées"); reload(); }) }, "Fermer toutes les autres sessions")),
      card("", table(["Appareil", "Adresse IP", "Ouverte le", "Dernière activité", ""], ses.sessions.map((x) =>
        h("tr", {}, td(x.device), td(x.ip), td(fmt(x.createdAt)), td(fmt(x.lastSeenAt)),
          h("td", {}, x.current ? h("span", { class: "badge gold" }, "Cette session") : h("button", { class: "btn", onclick: async () => { try { const r = await call("/api/admin/v2/sessions/revoke", { id: x.id }); done(r, "Session fermée"); reload(); } catch (e) { toast(e.message, true); } } }, "Fermer"))))))],
    roles: () => [card("Qui peut faire quoi", h("p", { class: "sub", style: "margin-bottom:12px" }, "Les droits sont contrôlés par le serveur : masquer un bouton ne suffit jamais, chaque action est vérifiée à chaque appel."),
      table(["Permission", ...team.roles.map((r) => rl(r.id))], team.permissions.map((p) => h("tr", {}, td(p.label), ...team.roles.map((r) => h("td", { style: "text-align:center" }, r.permissions.includes(p.key) ? h("span", { class: "ok" }, "✓") : h("span", { class: "mut" }, "·"))))))) ],
    backups: () => {
      const stale = bk.lastOkAt && Date.now() - new Date(bk.lastOkAt) > 36 * 3600e3;
      return [!bk.lastOkAt || stale ? h("div", { class: "banner" }, "Aucune sauvegarde réussie depuis plus de 36 heures. Vérifiez la planification.") : "",
        card("Sauvegardes de la base de données", h("p", { class: "sub", style: "margin-bottom:12px" }, "Dernière réussite : " + fmt(bk.lastOkAt) + ". Testez régulièrement une restauration sur une copie : une sauvegarde jamais restaurée n'est pas une garantie."),
          table(["Date", "Type", "Taille", "Résultat"], bk.backups.map((x) => h("tr", {}, td(fmt(x.at)), td(x.kind), td(x.size ? kb(x.size) : "—"), h("td", {}, h("span", { class: "badge " + (x.status === "ok" ? "gold" : "bad") }, x.status === "ok" ? "Réussie" : "Échec"))))))];
    },
  };
  const draw = () => {
    state.secTab = tab;
    bar.replaceChildren(...TABS.map(([k, l]) => h("button", { class: "chip" + (k === tab ? " on" : ""), onclick: () => { tab = k; draw(); } }, l)));
    body.replaceChildren(...views[tab]());
  };
  m.append(hero("Système", "Sécurité & équipe", "Protégez l'accès, répartissez les droits, gardez une trace de tout."), bar, body);
  if (!TABS.length) return body.append(card("", h("p", { class: "sub" }, "Vous n'avez pas les droits pour afficher cette section.")));
  draw();
}

return Object.assign(base, { settings: ["Sécurité & équipe", "Système", "✦", security] });
};
})();
