const $ = (selector) => document.querySelector(selector);
const state = { token: sessionStorage.getItem("kronos-admin-token") || "", members: [], selectedMember: null, currentView: "overview" };
const titles = { overview: "Vue d’ensemble", members: "Membres", audit: "Journal d’audit" };

function notify(message, error = false) {
  const node = $("#notice");
  node.textContent = message;
  node.className = message ? (error ? "notice error" : "notice") : "";
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("X-Admin-Token", state.token);
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...options, headers, cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (response.status === 403 && data.error === "admin_required") {
    $("#auth-panel").hidden = false;
    throw new Error("Connexion administrateur requise.");
  }
  if (!response.ok || data.ok === false) throw new Error(data.message || data.error || `Erreur HTTP ${response.status}`);
  $("#auth-panel").hidden = true;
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
  if (name === "audit") loadAudit();
}

function metric(label, value) {
  const box = element("div", "mini-metric");
  box.append(element("span", "", label), element("strong", "", value));
  return box;
}

async function loadOverview() {
  try {
    const [status, ready, robot] = await Promise.all([
      api("/api/admin/trading-status"),
      api("/api/ready").catch(() => null),
      api("/api/admin/auto-trade/requests").catch(() => null),
    ]);
    const requests = robot?.requests || [];
    const active = requests.filter((item) => item.approvalStatus === "approved" && !item.userPaused).length;
    $("#robot-state").textContent = ready?.ok ? (active ? "Opérationnel" : "En attente") : "À vérifier";
    $("#robot-copy").textContent = `${active} compte(s) autorisé(s) · santé système ${ready?.ok ? "OK" : "indisponible"}`;
    $("#orders-today").textContent = String(status.ordersConfirmedToday ?? 0);
    $("#daily-cap").textContent = String(status.dailyCapPerUser ?? "—");
    $("#broker-state").textContent = status.brokerConfigured ? "Configuré" : "Non configuré";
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

document.querySelectorAll(".nav-link").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
$("#refresh").addEventListener("click", () => showView(state.currentView));
$("#audit-refresh").addEventListener("click", loadAudit);
$("#member-search").addEventListener("input", renderMembers);
$("#close-detail").addEventListener("click", () => { $("#member-detail").hidden = true; });
$("#auth-form").addEventListener("submit", (event) => { event.preventDefault(); state.token = $("#admin-token").value; sessionStorage.setItem("kronos-admin-token", state.token); notify(""); showView(state.currentView); });
$("#logout").addEventListener("click", () => { state.token = ""; sessionStorage.removeItem("kronos-admin-token"); $("#auth-panel").hidden = false; $("#admin-token").value = ""; notify("Console verrouillée."); });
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
