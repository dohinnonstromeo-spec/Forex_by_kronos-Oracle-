const $ = (selector) => document.querySelector(selector);
const state = { token: sessionStorage.getItem("kronos-admin-token") || "", totp: sessionStorage.getItem("kronos-admin-totp") || "", adminRole: null, members: [], selectedMember: null, currentView: "overview", totpSetupPending: false };
const titles = { overview: "Vue d’ensemble", members: "Membres", autotrade: "Auto-trade", content: "Contenu du site", licenses: "Licences MT5", payments: "Paiements", settings: "Réglages", audit: "Journal d’audit" };

function notify(message, error = false) {
  const node = $("#notice");
  node.textContent = message;
  node.className = message ? (error ? "notice error" : "notice") : "";
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("X-Admin-Token", state.token);
  if (state.totp) headers.set("X-Admin-TOTP", state.totp);
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...options, headers, cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (response.status === 403 && data.error === "admin_required") {
    $("#auth-panel").hidden = false;
    throw new Error("Connexion administrateur requise.");
  }
  if (response.status === 401 && data.error === "totp_required") $("#mfa-panel").hidden = false;
  if (data.adminRole) state.adminRole = data.adminRole;
  if (!response.ok || data.ok === false) throw new Error(data.message || data.error || `Erreur HTTP ${response.status}`);
  $("#auth-panel").hidden = true;
  if (state.totp) $("#mfa-panel").hidden = true;
  return data;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text ?? "");
  return node;
}

function showView(name) {
  state.currentView = name;
  document.querySelectorAll(".view").forEach((view) => { view.hidden = view.id !== `view-${name}`; });
  document.querySelectorAll(".nav-link").forEach((button) => button.classList.toggle("active", button.dataset.view === name));
  $("#page-title").textContent = titles[name] || "Console";
  if (name === "overview") loadOverview();
  if (name === "members") loadMembers();
  if (name === "autotrade") loadAutoTrade();
  if (name === "content") loadContent();
  if (name === "licenses") loadLicenses();
  if (name === "payments") loadPayments();
  if (name === "settings") loadSettings();
  if (name === "audit") loadAudit();
}

function metric(label, value) {
  const box = element("div", "mini-metric");
  box.append(element("span", "", label), element("strong", "", value));
  return box;
}

async function loadOverview() {
  try {
    const [status, ready, robot, settings] = await Promise.all([
      api("/api/admin/trading-status"),
      api("/api/ready").catch(() => null),
      api("/api/admin/auto-trade/requests").catch(() => null),
      api("/api/admin/settings").catch(() => null),
    ]);
    const requests = robot?.requests || [];
    const active = requests.filter((item) => item.approvalStatus === "approved" && !item.userPaused).length;
    $("#robot-state").textContent = ready?.ok ? (active ? "Opérationnel" : "En attente") : "À vérifier";
    $("#robot-copy").textContent = `${active} compte(s) autorisé(s) · santé système ${ready?.ok ? "OK" : "indisponible"}`;
    $("#orders-today").textContent = String(status.ordersConfirmedToday ?? 0);
    $("#daily-cap").textContent = String(status.dailyCapPerUser ?? "—");
    $("#broker-state").textContent = status.brokerConfigured ? "Configuré" : "Non configuré";
    renderHealth(ready, status, requests, settings);
    $("#pause-title").textContent = status.paused ? "Trading en pause" : "Trading actif";
    $("#pause-copy").textContent = status.paused ? "Le coupe-circuit global est activé." : "Le trading global est autorisé selon les règles des comptes.";
    $("#pause-toggle").textContent = status.paused ? "Reprendre le trading" : "Pause d’urgence";
    $("#pause-toggle").dataset.next = String(!status.paused);
    $("#pause-toggle").disabled = false;
    const host = $("#uncertain-orders");
    host.replaceChildren();
    const orders = status.deliveryUnknownOrders || [];
    $("#uncertain-count").textContent = String(orders.length);
    if (!orders.length) host.append(element("p", "empty", "Aucun ordre à vérifier."));
    for (const order of orders) {
      const card = element("article", "uncertain-order");
      card.append(element("strong", "", `${order.pair || "Marché"} · ${order.direction || "—"}`));
      card.append(element("span", "", `${order.userEmail || "Compte inconnu"} · ${order.brokerSlot || "broker"} · ${order.id || ""}`));
      card.append(element("p", "", order.errorMessage || "Livraison non confirmée"));
      host.append(card);
    }
  } catch (error) { notify(error.message, true); }
}

function renderHealth(ready, trading, requests, settings) {
  const host = $("#health-status");
  host.replaceChildren();
  const storage = settings?.storageProvider === "postgresql" ? "PostgreSQL / Neon" : settings?.storageProvider === "supabase" ? "Supabase / PostgreSQL" : "SQLite local";
  host.append(metric(storage, ready?.ready ? "Disponible" : "Indisponible"));
  host.append(metric("Broker", trading?.brokerConfigured ? "Configuré" : "Non configuré"));
  host.append(metric("Robot", requests?.some((item) => item.approvalStatus === "approved") ? "Comptes actifs" : "Aucun compte actif"));
}

function appendButton(host, label, className, action) {
  const button = element("button", `button small ${className}`, label);
  button.type = "button";
  button.addEventListener("click", action);
  host.append(button);
  return button;
}

function requestConfirm(message) { return window.confirm(message); }

async function postAdmin(path, body) {
  return await api(path, { method: "POST", body: JSON.stringify(body) });
}

async function loadAutoTrade() {
  const host = $("#auto-trade-list");
  try {
    const data = await api("/api/admin/auto-trade/requests");
    host.replaceChildren();
    if (!data.requests?.length) { host.append(element("p", "empty", "Aucune demande ou configuration auto-trade.")); return; }
    for (const account of data.requests) {
      const card = element("article", "request-card");
      const head = element("div", "request-head");
      const identity = element("div");
      identity.append(element("p", "eyebrow", account.approvalStatus || "sans demande"), element("h3", "", account.userName || account.userEmail || account.userId), element("p", "subtle", account.userEmail || account.userId));
      head.append(identity, element("span", "pill", account.approvalStatus || "none")); card.append(head);
      const states = element("div", "request-states");
      states.append(metric("Demo", `${account.demo?.brokerConnected ? "Broker connecté" : "Sans broker"} · ${account.demo?.enabled ? "activé" : "arrêté"}`));
      states.append(metric("Live", `${account.live?.brokerConnected ? "Broker connecté" : "Sans broker"} · ${account.live?.authorized ? "autorisé" : "non autorisé"}`));
      card.append(states);
      const approval = element("div", "settings-grid");
      const days = fieldInput("Durée (jours)", "number", account.approvedUntil ? daysRemaining(account.approvedUntil) : 7, "1");
      const pairs = fieldInput("Paires (séparées par des virgules)", "text", (account.approvedPairs || []).join(", "), "");
      const risk = fieldInput("Risque %", "number", account.riskPercent ?? 0.5, "0.1");
      approval.append(days.wrap, pairs.wrap, risk.wrap);
      const approve = appendButton(approval, "Approuver / mettre à jour", "primary", async () => {
        const symbols = pairs.input.value.split(",").map((value) => value.trim()).filter(Boolean);
        if (!symbols.length) return notify("Saisis au moins une paire autorisée.", true);
        if (!requestConfirm(`Approuver l’auto-trade de ${account.userEmail || account.userId} avec ${symbols.join(", ")} et un risque de ${risk.input.value}% ?`)) return;
        try { await postAdmin("/api/admin/auto-trade/approve", { userId: account.userId, days: Number(days.input.value), pairs: symbols, riskPercent: Number(risk.input.value), analysisStyle: account.analysisStyle }); notify("Autorisation auto-trade enregistrée."); await loadAutoTrade(); }
        catch (error) { notify(error.message, true); }
      });
      approve.title = "Les autres plafonds de risque restent aux valeurs du serveur si non modifiés.";
      appendButton(approval, "Refuser", "danger", async () => {
        if (!requestConfirm(`Refuser la demande auto-trade de ${account.userEmail || account.userId} ?`)) return;
        try { await postAdmin("/api/admin/auto-trade/reject", { userId: account.userId, reason: "Refus depuis la console admin" }); notify("Demande refusée."); await loadAutoTrade(); } catch (error) { notify(error.message, true); }
      });
      appendButton(approval, "Révoquer", "danger", async () => {
        if (!requestConfirm(`Révoquer immédiatement l’autorisation auto-trade de ${account.userEmail || account.userId} ?`)) return;
        try { await postAdmin("/api/admin/auto-trade/revoke", { userId: account.userId }); notify("Autorisation révoquée."); await loadAutoTrade(); } catch (error) { notify(error.message, true); }
      });
      card.append(approval);

      const live = element("div", "request-actions");
      const liveButton = appendButton(live, account.live?.authorized ? "Révoquer l’accès live" : "Autoriser le live", account.live?.authorized ? "danger" : "primary", async () => {
        const verb = account.live?.authorized ? "révoquer l’accès live" : "autoriser le trading en argent réel";
        if (!requestConfirm(`Confirmer : ${verb} pour ${account.userEmail || account.userId} ?`)) return;
        try { await postAdmin("/api/admin/auto-trade/authorize-live", { userId: account.userId, authorized: !account.live?.authorized }); notify("Autorisation live mise à jour."); await loadAutoTrade(); } catch (error) { notify(error.message, true); }
      });
      live.append(element("p", "subtle", "Toute autorisation live demande une confirmation explicite.")); card.append(live);

      const scalp = element("div", "scalp-config"); scalp.append(element("h4", "", "Réglages scalp"));
      const enabled = fieldInput("Scalp actif", "checkbox", account.scalpEnabled);
      const scalpPairs = fieldInput("Paires scalp", "text", (account.scalpPairs || []).join(", "), "XAU/USD");
      const target = fieldInput("Objectif ($)", "number", account.scalpProfitTargetAmount ?? 1, "0.3");
      const loss = fieldInput("Perte max ($)", "number", account.scalpLossLimitAmount ?? 2, "0.3");
      const hold = fieldInput("Durée max (secondes)", "number", account.scalpMaxHoldSeconds ?? 3600, "5");
      const lotMode = fieldSelect("Taille", [["auto", "Automatique"], ["fixed", "Fixe"]], account.scalpLotMode || "auto");
      const fixedLot = fieldInput("Lot fixe", "number", account.scalpFixedLot ?? "", "0.01");
      scalp.append(enabled.wrap, scalpPairs.wrap, target.wrap, loss.wrap, hold.wrap, lotMode.wrap, fixedLot.wrap);
      appendButton(scalp, "Enregistrer les réglages scalp", "secondary", async () => {
        const scalpPairValues = scalpPairs.input.value.split(",").map((value) => value.trim()).filter(Boolean);
        if (enabled.input.checked && !requestConfirm(`Activer/configurer le scalp pour ${account.userEmail || account.userId} ?`)) return;
        try { await postAdmin("/api/admin/auto-trade/scalp-settings", { userId: account.userId, scalpEnabled: enabled.input.checked, scalpPairs: scalpPairValues, scalpProfitTargetAmount: Number(target.input.value), scalpLossLimitAmount: Number(loss.input.value), scalpMaxHoldSeconds: Number(hold.input.value), scalpLotMode: lotMode.input.value, scalpFixedLot: Number(fixedLot.input.value) }); notify("Réglages scalp enregistrés."); await loadAutoTrade(); } catch (error) { notify(error.message, true); }
      });
      card.append(scalp); host.append(card);
    }
  } catch (error) { host.replaceChildren(element("p", "empty", error.message)); notify(error.message, true); }
}

function daysRemaining(until) { return Math.max(1, Math.ceil((new Date(until).getTime() - Date.now()) / 86400000)); }

function fieldInput(label, type, value, min = "") {
  const wrap = element("label", "field"); wrap.append(element("span", "", label));
  const input = document.createElement("input"); input.type = type;
  if (type === "checkbox") input.checked = Boolean(value); else input.value = String(value ?? "");
  if (min) input.min = min;
  wrap.append(input); return { wrap, input };
}

function fieldSelect(label, options, selected) {
  const wrap = element("label", "field"); wrap.append(element("span", "", label));
  const input = document.createElement("select");
  for (const [value, text] of options) { const option = element("option", "", text); option.value = value; option.selected = value === selected; input.append(option); }
  wrap.append(input); return { wrap, input };
}

async function loadContent() {
  const host = $("#content-list");
  try {
    const [registry, content] = await Promise.all([api("/api/admin/site-content/registry"), fetch("/api/site-content", { cache: "no-store" }).then((response) => response.json())]);
    host.replaceChildren();
    const entries = registry.registry || [];
    if (!entries.length) { host.append(element("p", "empty", "Le registre ne contient aucun champ.")); return; }
    const groups = new Map();
    for (const item of entries) { if (!groups.has(item.page)) groups.set(item.page, []); groups.get(item.page).push(item); }
    for (const [page, items] of groups) {
      const details = document.createElement("details"); details.className = "content-group";
      const summary = element("summary", "", `${page} · ${items.length} champ(s)`); details.append(summary);
      for (const item of items) {
        const value = content.overrides?.[item.key] || "";
        const card = element("section", "content-field");
        card.append(element("h3", "", item.label), element("code", "", item.key));
        const editor = document.createElement("textarea"); editor.rows = 3; editor.placeholder = "Laisse vide pour conserver le texte par défaut"; editor.value = value; editor.setAttribute("aria-label", item.label);
        const preview = element("pre", "content-preview", value || "Aucune surcharge : le texte par défaut du site reste affiché.");
        editor.addEventListener("input", () => { preview.textContent = editor.value || "Aucune surcharge : le texte par défaut du site reste affiché."; });
        const actions = element("div", "request-actions");
        appendButton(actions, "Enregistrer après aperçu", "primary", async () => {
          if (!requestConfirm(`Enregistrer la modification de « ${item.label} » ?`)) return;
          try { await postAdmin("/api/admin/site-content/set", { key: item.key, value: editor.value }); notify(`Contenu enregistré : ${item.label}`); } catch (error) { notify(error.message, true); }
        });
        appendButton(actions, "Réinitialiser", "secondary", async () => {
          if (!requestConfirm(`Restaurer la valeur par défaut de « ${item.label} » ?`)) return;
          try { await postAdmin("/api/admin/site-content/reset", { key: item.key }); editor.value = ""; preview.textContent = "Valeur par défaut restaurée."; notify("Valeur par défaut restaurée."); } catch (error) { notify(error.message, true); }
        });
        card.append(editor, element("span", "subtle", item.richText ? "Aperçu texte sécurisé · balisage assaini par le serveur à l’enregistrement." : "Aperçu texte."), preview, actions); details.append(card);
      }
      host.append(details);
    }
  } catch (error) { host.replaceChildren(element("p", "empty", error.message)); notify(error.message, true); }
}

let licences = [];
function renderLicenses() {
  const body = $("#licenses-list"); body.replaceChildren();
  const query = $("#license-search").value.trim().toLocaleLowerCase("fr");
  const filtered = licences.filter((item) => `${item.customerName} ${item.userEmail} ${item.account1} ${item.account2} ${item.status}`.toLocaleLowerCase("fr").includes(query));
  if (!filtered.length) { const row = element("tr"); const cell = element("td", "empty", "Aucune licence correspondante."); cell.colSpan = 5; row.append(cell); body.append(row); return; }
  for (const item of filtered) {
    const row = element("tr");
    const customer = element("td"); customer.append(element("strong", "", item.customerName), element("small", "subtle", item.userEmail || item.whatsapp || ""));
    row.append(customer, element("td", "", [item.account1, item.account2].filter(Boolean).join(" · ") || "—"), element("td", "", item.expiresOn || "—"), element("td", "", item.status));
    const actions = element("td", "license-actions");
    appendButton(actions, "Modifier", "secondary", () => editLicense(item));
    if (item.status !== "delivered") appendButton(actions, "Marquer livrée", "primary", () => deliverLicense(item));
    if (item.status !== "disabled") appendButton(actions, "Désactiver", "danger", () => disableLicense(item));
    row.append(actions); body.append(row);
  }
}

async function loadLicenses() {
  try { const data = await api("/api/admin/mt5-licenses"); licences = data.licences || []; renderLicenses(); }
  catch (error) { notify(error.message, true); }
}

function editLicense(item) {
  const form = $("#license-form");
  for (const key of ["id", "customerName", "whatsapp", "account1", "account2", "expiresOn", "status"]) form.elements.namedItem(key).value = item[key] || "";
  form.elements.namedItem("userEmail").value = item.userEmail || "";
  $("#license-form-title").textContent = "Modifier une licence";
  form.scrollIntoView({ behavior: "smooth", block: "center" });
}

function resetLicenseForm() { $("#license-form").reset(); $("#license-form-title").textContent = "Créer une licence"; }

async function deliverLicense(item) {
  const draft = { customerName: item.customerName, whatsapp: item.whatsapp || "", account1: item.account1 || "", account2: item.account2 || "", expiresOn: item.expiresOn || "", status: "delivered", id: item.id };
  if (!draft.account1 || !draft.expiresOn || !draft.whatsapp) return editLicense({ ...item, status: "delivered" });
  if (!requestConfirm(`Marquer la licence de ${item.customerName} comme livrée ?`)) return;
  try { await postAdmin("/api/admin/mt5-licenses/update", draft); notify("Licence marquée comme livrée."); await loadLicenses(); } catch (error) { notify(error.message, true); }
}

async function disableLicense(item) {
  if (!requestConfirm(`Désactiver la licence de ${item.customerName} ?`)) return;
  try { await postAdmin("/api/admin/mt5-licenses/update", { id: item.id, customerName: item.customerName, whatsapp: item.whatsapp || "", account1: item.account1 || "", account2: item.account2 || "", expiresOn: item.expiresOn || "", status: "disabled" }); notify("Licence désactivée."); await loadLicenses(); } catch (error) { notify(error.message, true); }
}

function renderMembers() {
  const body = $("#members-list");
  body.replaceChildren();
  const query = $("#member-search").value.trim().toLocaleLowerCase("fr");
  const members = state.members.filter((member) => `${member.name || ""} ${member.email || ""}`.toLocaleLowerCase("fr").includes(query));
  if (!members.length) {
    const row = element("tr"); const cell = element("td", "empty", "Aucun membre trouvé."); cell.colSpan = 4; row.append(cell); body.append(row); return;
  }
  for (const member of members) {
    const row = element("tr");
    const name = element("td"); name.append(element("strong", "", member.name || "Sans nom"), element("small", "subtle", member.email || ""));
    row.append(name, element("td", "", member.plan || "free"), element("td", "", member.createdAt ? new Date(member.createdAt).toLocaleDateString("fr-FR") : "—"));
    const action = element("td"); const button = element("button", "button small secondary", "Ouvrir"); button.addEventListener("click", () => openMember(member)); action.append(button); row.append(action); body.append(row);
  }
}

async function loadMembers() {
  try { const data = await api("/api/admin/members"); state.members = data.users || []; renderMembers(); }
  catch (error) { notify(error.message, true); }
}

async function openMember(member) {
  try {
    const data = await api(`/api/admin/members/${encodeURIComponent(member.id)}`);
    state.selectedMember = data.user;
    $("#detail-name").textContent = data.user.name || "Membre";
    $("#detail-email").textContent = data.user.email || "";
    $("#member-role").value = data.user.role || "user";
    $("#role-actions").hidden = state.adminRole !== "super_admin";
    const metrics = $("#detail-metrics"); metrics.replaceChildren(
      metric("Analyses", data.performance.totalAnalyses), metric("Gagnantes", data.performance.wins),
      metric("En cours", data.performance.open), metric("Ordres incertains", data.trading.uncertain),
      metric("Sessions actives", data.account.activeSessions), metric("Plan", data.user.plan),
    );
    $("#member-detail").hidden = false;
    $("#member-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) { notify(error.message, true); }
}

async function loadAudit() {
  try {
    const data = await api("/api/admin/audit?limit=100");
    const body = $("#audit-list"); body.replaceChildren();
    if (!data.entries.length) { const row = element("tr"); const cell = element("td", "empty", "Aucune action journalisée pour le moment."); cell.colSpan = 6; row.append(cell); body.append(row); return; }
    for (const entry of data.entries) {
      const row = element("tr");
      row.append(element("td", "", entry.at ? new Date(entry.at).toLocaleString("fr-FR") : "—"));
      row.append(element("td", "", entry.actor)); row.append(element("td", "", entry.action));
      row.append(element("td", "", entry.target || "—")); row.append(element("td", "", JSON.stringify(entry.detail || {})));
      row.append(element("td", "", entry.ip || "—")); body.append(row);
    }
  } catch (error) { notify(error.message, true); }
}

async function loadPayments() {
  try {
    const [orders, config] = await Promise.all([api("/api/admin/orders"), api("/api/payments/config")]);
    $("#payment-provider").textContent = `Fournisseur : ${config.provider} · mode ${config.mode} · ${config.configured ? "configuré" : "non configuré"} · lecture seule`;
    const body = $("#payments-list"); body.replaceChildren();
    if (!orders.orders?.length) { const row = element("tr"); const cell = element("td", "empty", "Aucune commande."); cell.colSpan = 6; row.append(cell); body.append(row); return; }
    for (const order of orders.orders) {
      const row = element("tr");
      row.append(element("td", "", order.id), element("td", "", order.userEmail || "—"), element("td", "", order.product), element("td", "", `${order.amount} ${order.currency}`), element("td", "", order.status), element("td", "", order.createdAt ? new Date(order.createdAt).toLocaleString("fr-FR") : "—"));
      body.append(row);
    }
  } catch (error) { notify(error.message, true); }
}

async function loadSettings() {
  try {
    const data = await api("/api/admin/settings");
    $("#setting-order-cap").value = data.settings.trade_daily_order_cap;
    $("#setting-global-pause").checked = data.settings.trading_paused;
    $("#totp-status").textContent = "La configuration 2FA est personnelle à chaque compte administrateur.";
  } catch (error) { notify(error.message, true); }
}

async function saveSetting(key, value) {
  try { await postAdmin("/api/admin/settings", { key, value }); notify("Réglage enregistré."); await loadSettings(); }
  catch (error) { notify(error.message, true); }
}

async function downloadAuditCsv() {
  try {
    const headers = new Headers();
    if (state.token) headers.set("X-Admin-Token", state.token);
    if (state.totp) headers.set("X-Admin-TOTP", state.totp);
    const response = await fetch("/api/admin/audit/export.csv?limit=5000", { headers, cache: "no-store" });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (data.error === "totp_required") $("#mfa-panel").hidden = false;
      if (data.error === "admin_required") $("#auth-panel").hidden = false;
      throw new Error(data.message || data.error || `Erreur HTTP ${response.status}`);
    }
    const blob = await response.blob(); const url = URL.createObjectURL(blob);
    const link = document.createElement("a"); link.href = url; link.download = "kronos-admin-audit.csv"; link.click(); URL.revokeObjectURL(url);
  } catch (error) { notify(error.message, true); }
}

async function beginTotpEnrollment() {
  try {
    const result = await postAdmin("/api/admin/2fa/enroll", {});
    state.totpSetupPending = true;
    $("#totp-secret").hidden = false;
    $("#totp-secret").textContent = `Clé de configuration à saisir dans une application TOTP : ${result.secret}\nURI : ${result.otpauthUrl}`;
    $("#mfa-copy").textContent = "Ajoute cette clé dans ton application, puis saisis le code généré pour activer le 2FA.";
    $("#mfa-panel").hidden = false; $("#mfa-code").focus();
  } catch (error) { notify(error.message, true); }
}

document.querySelectorAll(".nav-link").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
$("#refresh").addEventListener("click", () => showView(state.currentView));
$("#audit-refresh").addEventListener("click", loadAudit);
$("#auto-refresh").addEventListener("click", loadAutoTrade);
$("#content-refresh").addEventListener("click", loadContent);
$("#health-refresh").addEventListener("click", loadOverview);
$("#license-search").addEventListener("input", renderLicenses);
$("#license-cancel").addEventListener("click", resetLicenseForm);
$("#payments-refresh").addEventListener("click", loadPayments);
$("#settings-refresh").addEventListener("click", loadSettings);
$("#settings-form").addEventListener("submit", (event) => {
  event.preventDefault(); const value = Number($("#setting-order-cap").value);
  if (!Number.isInteger(value) || value < 1 || value > 200) return notify("Le plafond doit être un entier entre 1 et 200.", true);
  if (!requestConfirm(`Fixer le plafond quotidien à ${value} ordre(s) par membre ?`)) return;
  saveSetting("trade_daily_order_cap", value);
});
$("#settings-pause-save").addEventListener("click", () => {
  const value = $("#setting-global-pause").checked;
  if (!requestConfirm(`${value ? "Activer" : "Désactiver"} la pause globale du trading ?`)) return;
  saveSetting("trading_paused", value);
});
$("#totp-enroll").addEventListener("click", beginTotpEnrollment);
$("#mfa-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const code = $("#mfa-code").value.trim();
  if (!/^\d{6}$/.test(code)) return notify("Le code doit contenir 6 chiffres.", true);
  if (state.totpSetupPending) {
    try {
      await postAdmin("/api/admin/2fa/verify", { code }); state.totpSetupPending = false; state.totp = code;
      sessionStorage.setItem("kronos-admin-totp", code); $("#mfa-panel").hidden = true;
      $("#totp-status").textContent = "2FA TOTP activé."; notify("Authentification à deux facteurs activée."); showView(state.currentView);
    } catch (error) { notify(error.message, true); }
  } else {
    state.totp = code; sessionStorage.setItem("kronos-admin-totp", code); $("#mfa-panel").hidden = true; showView(state.currentView);
  }
});
$("#audit-export").addEventListener("click", (event) => { event.preventDefault(); downloadAuditCsv(); });
$("#save-member-role").addEventListener("click", async () => {
  const member = state.selectedMember; const role = $("#member-role").value; if (!member) return;
  if (!requestConfirm(`Attribuer le rôle « ${role} » à ${member.email} ? Toutes ses sessions seront révoquées.`)) return;
  try { await postAdmin("/api/admin/members/role", { userId: member.id, role }); notify("Rôle modifié; la personne devra se reconnecter."); await loadMembers(); await openMember(member); }
  catch (error) { notify(error.message, true); }
});
$("#reset-member-totp").addEventListener("click", async () => {
  const member = state.selectedMember; if (!member) return;
  if (!requestConfirm(`Réinitialiser le TOTP de ${member.email} ? Cette personne devra le configurer à nouveau.`)) return;
  try { await postAdmin("/api/admin/2fa/reset", { userId: member.id }); notify("TOTP réinitialisé."); }
  catch (error) { notify(error.message, true); }
});
$("#license-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = event.currentTarget; const body = Object.fromEntries(new FormData(form));
  const id = body.id; delete body.id;
  if (id) body.id = id;
  const path = id ? "/api/admin/mt5-licenses/update" : "/api/admin/mt5-licenses";
  if (body.status === "delivered" && !requestConfirm(`Confirmer la livraison de la licence à ${body.customerName} ?`)) return;
  try { await postAdmin(path, body); notify(id ? "Licence modifiée." : "Licence créée."); resetLicenseForm(); await loadLicenses(); }
  catch (error) { notify(error.message, true); }
});
$("#member-search").addEventListener("input", renderMembers);
$("#close-detail").addEventListener("click", () => { $("#member-detail").hidden = true; });
$("#auth-form").addEventListener("submit", (event) => { event.preventDefault(); state.token = $("#admin-token").value; sessionStorage.setItem("kronos-admin-token", state.token); notify(""); showView(state.currentView); });
$("#logout").addEventListener("click", () => { state.token = ""; state.totp = ""; sessionStorage.removeItem("kronos-admin-token"); sessionStorage.removeItem("kronos-admin-totp"); $("#auth-panel").hidden = false; $("#admin-token").value = ""; notify("Console verrouillée."); });
$("#pause-toggle").addEventListener("click", async (event) => {
  const paused = event.currentTarget.dataset.next === "true";
  const action = paused ? "activer la pause d’urgence" : "reprendre le trading";
  if (!window.confirm(`Confirmer : ${action} pour tous les comptes ?`)) return;
  try { await api("/api/admin/trading-pause", { method: "POST", body: JSON.stringify({ paused }) }); notify(paused ? "Pause d’urgence activée." : "Trading repris."); await loadOverview(); }
  catch (error) { notify(error.message, true); }
});
$("#grant-premium").addEventListener("click", async () => {
  const member = state.selectedMember; const days = Number($("#premium-days").value);
  if (!member || !Number.isInteger(days) || days < 1 || days > 730) return notify("Durée invalide (1 à 730 jours).", true);
  if (!window.confirm(`Accorder ${days} jours de Premium à ${member.email} ?`)) return;
  try { const result = await api("/api/admin/grant-premium", { method: "POST", body: JSON.stringify({ email: member.email, days }) }); notify(result.message || "Premium accordé."); await loadMembers(); await openMember(member); }
  catch (error) { notify(error.message, true); }
});
$("#revoke-premium").addEventListener("click", async () => {
  const member = state.selectedMember; if (!member) return;
  if (!window.confirm(`Retirer immédiatement le Premium de ${member.email} ?`)) return;
  try { const result = await api("/api/admin/revoke-premium", { method: "POST", body: JSON.stringify({ email: member.email }) }); notify(result.message || "Premium retiré."); await loadMembers(); await openMember(member); }
  catch (error) { notify(error.message, true); }
});

showView("overview");
