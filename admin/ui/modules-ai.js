(function () {
const prev = window.CC_MODULES;
window.CC_MODULES = function (C) {
"use strict";
const { h, num, api, toast, card, state } = C;
const base = prev ? prev(C) : {};

const TOPICS = [
  ["Idées de promos", "Propose-moi 3 promotions adaptées à mes ventes actuelles, avec un code, une durée et une phrase d'annonce."],
  ["Textes marketing", "Écris des textes courts pour vendre mon indicateur SMC et mon abonnement Premium : un titre, une description et un message WhatsApp."],
  ["Améliorer le design", "Quelles améliorations de design du site auraient le plus d'effet sur les inscriptions et les ventes, surtout sur mobile ?"],
  ["Parcours client", "Où les visiteurs risquent-ils d'abandonner entre l'arrivée sur le site et le paiement ? Que corriger en premier ?"],
  ["Rapport de la semaine", "Fais-moi le rapport de la semaine : ce qui va bien, ce qui va mal, et les 3 actions les plus utiles à faire maintenant."],
];
const KIND_LABEL = { promo: "Promotion", marketing: "Marketing", design: "Design", ux: "Expérience", action: "Action" };

async function copy(text, button) {
  try { await navigator.clipboard.writeText(text); button.textContent = "Copié"; } catch { button.textContent = "Copie impossible"; }
  setTimeout(() => { button.textContent = "Copier le texte"; }, 1800);
}

function proposalCard(p) {
  const parts = [h("div", { class: "ai-kind" }, KIND_LABEL[p.kind] || "Action"), h("h3", {}, p.title)];
  if (p.reason) parts.push(h("p", { class: "sub" }, p.reason));
  if (p.copy) parts.push(h("blockquote", { class: "ai-copy" }, p.copy));
  const actions = [];
  if (p.copy) { const b = h("button", { class: "btn", type: "button" }, "Copier le texte"); b.addEventListener("click", () => copy(p.copy, b)); actions.push(b); }
  if (p.promo) {
    const pr = p.promo;
    parts.push(h("p", { class: "ai-promo" }, `${pr.mode === "auto" ? "Remise automatique" : "Code " + pr.code} · ${pr.value}${pr.type === "percent" ? " %" : ""} · ${pr.durationDays} jours · produit : ${pr.productId}${pr.maxUses ? " · " + pr.maxUses + " utilisations max" : ""}`));
    const b = h("button", { class: "btn gold", type: "button" }, "Créer en brouillon");
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        const now = new Date();
        await api("/api/admin/v2/catalog/promo", {
          mode: pr.mode, type: pr.type, value: pr.value, code: pr.mode === "auto" ? "" : pr.code,
          products: [pr.productId], startsAt: now.toISOString(), endsAt: new Date(now.getTime() + pr.durationDays * 864e5).toISOString(),
          maxUses: pr.maxUses, banner: pr.banner || "", active: false,
        });
        b.textContent = "Brouillon créé";
        toast("Promotion créée en brouillon. Active-la dans Catalogue & Promos.");
      } catch (e) { b.disabled = false; toast(e.message, true); }
    });
    actions.push(b);
  }
  if (actions.length) parts.push(h("div", { class: "row" }, ...actions));
  return h("article", { class: "card ai-proposal" }, ...parts);
}

async function advisor(m) {
  let status = {};
  try { status = await api("/api/admin/v2/ai/status"); } catch (e) { status = { enabled: false, error: e.message }; }
  m.append(h("div", { class: "hero" }, h("p", { class: "eyebrow" }, "Pilotage"), h("h1", {}, "Conseiller IA"),
    h("p", { class: "sub" }, "Il lit tes chiffres, te propose des idées, et ne change rien sans ton clic.")));
  if (!status.enabled) {
    m.append(card("Activer le conseiller",
      h("p", { class: "sub" }, "Le conseiller n'est pas encore branché. Il fonctionne avec une IA ouverte et gratuite :"),
      h("ol", { class: "ai-steps" },
        h("li", {}, "Crée un compte gratuit sur console.groq.com (ou openrouter.ai) et génère une clé API."),
        h("li", {}, "Dans Render, ajoute la variable AI_PROVIDER avec la valeur groq (ou openrouter)."),
        h("li", {}, "Ajoute la variable AI_API_KEY avec ta clé. Ne la partage jamais dans une conversation."),
        h("li", {}, "Redéploie le site, puis reviens sur cette page.")),
      status.error && status.error !== "ai_disabled" ? h("p", { class: "sub" }, "Détail : " + status.error) : ""));
    return;
  }
  const log = h("div", { class: "ai-log", "aria-live": "polite" });
  const box = h("textarea", { class: "ai-input", rows: "3", maxlength: "1500", placeholder: "Pose ta question : promo, texte, design, parcours client…" });
  const send = h("button", { class: "btn gold", type: "button" }, "Demander");
  const quota = h("p", { class: "sub ai-quota" }, `${num(status.usedToday || 0)} / ${num(status.dailyLimit || 0)} messages aujourd'hui · modèle ${status.model}`);
  const history = [];
  async function ask(text) {
    text = String(text || "").trim();
    if (text.length < 3) return;
    box.value = ""; send.disabled = true; send.textContent = "Réflexion…";
    log.append(h("div", { class: "ai-me" }, text));
    const wait = h("div", { class: "ai-bot ai-wait" }, "Le conseiller analyse tes chiffres…");
    log.append(wait);
    try {
      const r = await api("/api/admin/v2/ai/ask", { message: text, history });
      wait.remove();
      history.push({ role: "user", content: text }, { role: "assistant", content: r.answer || "" });
      if (r.answer) log.append(h("div", { class: "ai-bot" }, r.answer));
      (r.proposals || []).forEach((p) => log.append(proposalCard(p)));
      quota.textContent = `${num(r.usedToday)} / ${num(r.dailyLimit)} messages aujourd'hui · modèle ${status.model}`;
    } catch (e) { wait.remove(); log.append(h("div", { class: "ai-bot ai-err" }, e.message)); }
    send.disabled = false; send.textContent = "Demander";
    log.lastElementChild?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  send.addEventListener("click", () => ask(box.value));
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) ask(box.value); });
  m.append(
    h("div", { class: "row ai-topics" }, ...TOPICS.map(([label, prompt]) => h("button", { class: "chip", type: "button", onclick: () => ask(prompt) }, label))),
    log,
    card("", box, h("div", { class: "row" }, send), quota),
  );
}

return Object.assign(base, { advisor: ["Conseiller IA", "Système", "✧", advisor] });
};
})();
