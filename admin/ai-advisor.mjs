// Conseiller IA de l'espace admin (Command Center).
//
// - Fonctionne avec n'importe quel service « compatible OpenAI » (Groq, OpenRouter, Together,
//   Ollama…) : Llama, Qwen, GPT-OSS et autres modèles ouverts.
// - Ne reçoit que des chiffres agrégés : aucun nom, e-mail, mot de passe, clé ou jeton.
// - Ne modifie rien : il renvoie des propositions, que l'admin applique lui-même.
// Variables d'environnement : AI_PROVIDER (groq | openrouter | custom), AI_API_KEY,
// AI_API_BASE_URL (custom), AI_MODEL (facultatif), AI_DAILY_LIMIT (défaut 40).

const PROVIDERS = {
  groq: { base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  openrouter: { base: "https://openrouter.ai/api/v1", model: "meta-llama/llama-3.3-70b-instruct:free" },
};
const KINDS = new Set(["promo", "marketing", "design", "ux", "action"]);
const MAX_MESSAGE = 1500;

export const AI_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ai_advisor_usage (day text PRIMARY KEY, count integer NOT NULL DEFAULT 0)`,
];

export function resolveAiConfig(env = {}) {
  const provider = String(env.AI_PROVIDER || "").trim().toLowerCase();
  const apiKey = String(env.AI_API_KEY || "").trim();
  const preset = PROVIDERS[provider] || null;
  const base = String(env.AI_API_BASE_URL || preset?.base || "").trim().replace(/\/+$/, "");
  const model = String(env.AI_MODEL || preset?.model || "").trim();
  const enabled = Boolean(apiKey && /^https:\/\//i.test(base) && model);
  const dailyLimit = Math.max(1, Math.min(500, Number(env.AI_DAILY_LIMIT) || 40));
  return { enabled, provider: provider || null, base, model, apiKey, dailyLimit };
}

const clip = (value, max) => String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
const today = () => new Date().toISOString().slice(0, 10);

export function parseAdvisorReply(text, productIds = []) {
  const raw = String(text || "");
  let data = null;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { data = JSON.parse(raw.slice(start, end + 1)); } catch { data = null; }
  }
  if (!data || typeof data !== "object") return { answer: clip(raw, 4000), proposals: [] };
  const proposals = [];
  for (const item of Array.isArray(data.proposals) ? data.proposals.slice(0, 8) : []) {
    if (!item || typeof item !== "object") continue;
    const kind = KINDS.has(item.kind) ? item.kind : "action";
    const proposal = { kind, title: clip(item.title, 120), reason: clip(item.reason, 500), copy: clip(item.copy, 900) };
    if (!proposal.title) continue;
    if (kind === "promo" && item.promo && typeof item.promo === "object") {
      const p = item.promo;
      const mode = p.mode === "auto" ? "auto" : "code";
      const type = p.type === "fixed" ? "fixed" : "percent";
      const value = Number(p.value);
      const code = clip(p.code, 32).toUpperCase().replace(/[^A-Z0-9_-]/g, "");
      const productId = productIds.includes(p.productId) ? p.productId : null;
      const days = Math.max(1, Math.min(60, Math.round(Number(p.durationDays) || 7)));
      const maxUses = Math.max(0, Math.min(1000, Math.round(Number(p.maxUses) || 0)));
      const valueOk = Number.isFinite(value) && value > 0 && (type === "percent" ? value >= 1 && value <= 50 : true);
      if (valueOk && productId && (mode === "auto" || code.length >= 2)) {
        proposal.promo = { mode, type, value, code: mode === "auto" ? "" : code, productId, durationDays: days, maxUses, banner: clip(p.banner, 200) };
      }
    }
    proposals.push(proposal);
  }
  return { answer: clip(data.answer, 4000), proposals };
}

function buildSystemPrompt() {
  return [
    "Tu es le conseiller de l'administrateur de Viceinté, un site francophone d'analyse de trading (Forex, or) qui vend un abonnement Premium et l'indicateur MetaTrader 5 « Advanced SMC Suite ». Les clients sont surtout au Bénin et en Afrique de l'Ouest, souvent sur mobile, et paient en Mobile Money (FCFA).",
    "Ton rôle : proposer à l'administrateur de bonnes promotions, des textes marketing, des améliorations de design et d'expérience utilisateur, et des priorités de gestion. Réponds en français simple, concret, sans jargon.",
    "Règles : base-toi sur les chiffres fournis et dis-le quand les données sont trop faibles pour conclure. N'invente aucun chiffre. Ne promets aucun gain de trading. Reste honnête : pas de fausse urgence, pas de faux témoignages. Les remises restent raisonnables (5 à 30 %). Tu ne peux rien modifier toi-même : tu proposes, l'administrateur décide.",
    "Format de sortie OBLIGATOIRE : un seul objet JSON, sans texte autour, de la forme {\"answer\": \"réponse courte en français\", \"proposals\": [ ... ]}.",
    "Chaque proposition : {\"kind\": \"promo|marketing|design|ux|action\", \"title\": \"titre court\", \"reason\": \"pourquoi, en une ou deux phrases\", \"copy\": \"texte prêt à copier si pertinent\"}.",
    "Pour kind=promo, ajoute \"promo\": {\"mode\": \"code|auto\", \"type\": \"percent|fixed\", \"value\": nombre, \"code\": \"CODE\", \"productId\": \"un id de la liste products\", \"durationDays\": 1 à 60, \"maxUses\": 0 à 1000, \"banner\": \"phrase d'annonce\"}.",
    "Donne entre 2 et 6 propositions, classées de la plus utile à la moins utile.",
  ].join("\n");
}

export function createAiAdvisorRoutes(deps) {
  const { sqlRun, sqlGet, sqlAll, sendJson, readBody } = deps;
  const getConfig = () => resolveAiConfig(deps.env || process.env);
  const recent = [];

  async function safe(fn, fallback) { try { return await fn(); } catch { return fallback; } }

  async function buildContext() {
    const now = new Date();
    const d30 = new Date(now.getTime() - 30 * 864e5).toISOString();
    const d14 = new Date(now.getTime() - 14 * 864e5).toISOString();
    const d7 = new Date(now.getTime() - 7 * 864e5).toISOString();
    const members = await safe(() => sqlGet("SELECT COUNT(*) AS total, SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS new7d FROM users", [d7]), {});
    const premium = await safe(() => sqlGet("SELECT COUNT(*) AS n FROM users WHERE plan = 'premium' AND (premium_until IS NULL OR premium_until > ?)", [now.toISOString()]), {});
    const orders = await safe(() => sqlAll("SELECT product, status, currency, COUNT(*) AS n, COALESCE(SUM(amount),0) AS total FROM payment_orders WHERE created_at >= ? GROUP BY product, status, currency", [d30]), []);
    const signupRows = await safe(() => sqlAll("SELECT created_at FROM users WHERE created_at >= ?", [d14]), []);
    const products = await safe(() => sqlAll("SELECT id, label, kind, amount, currency, active FROM catalog_products ORDER BY sort"), []);
    const promos = await safe(() => sqlAll("SELECT code, mode, type, value, products, ends_at, max_uses, used, active FROM promos WHERE active = 1"), []);
    const byDay = {};
    for (const row of signupRows) { const day = String(row.created_at).slice(0, 10); byDay[day] = (byDay[day] || 0) + 1; }
    return {
      date: now.toISOString().slice(0, 10),
      members: { total: Number(members?.total) || 0, new7d: Number(members?.new7d) || 0, premiumActive: Number(premium?.n) || 0 },
      signupsPerDay14d: Object.entries(byDay).sort().map(([day, n]) => ({ day, n })),
      orders30d: orders.map((o) => ({ product: o.product, status: o.status, currency: o.currency, count: Number(o.n) || 0, total: Math.round(Number(o.total) || 0) })),
      products: products.map((p) => ({ id: p.id, label: clip(p.label, 80), kind: p.kind, amount: Number(p.amount), currency: p.currency, active: Boolean(Number(p.active)) })),
      activePromos: promos.map((p) => ({ code: p.code || "(automatique)", type: p.type, value: Number(p.value), endsAt: p.ends_at || null, maxUses: Number(p.max_uses) || 0, used: Number(p.used) || 0 })),
    };
  }

  async function takeQuota(config) {
    const day = today();
    await sqlRun("INSERT INTO ai_advisor_usage (day, count) VALUES (?, 0) ON CONFLICT (day) DO NOTHING", [day]);
    const claimed = await sqlRun("UPDATE ai_advisor_usage SET count = count + 1 WHERE day = ? AND count < ?", [day, config.dailyLimit]);
    return Number(claimed?.rowCount ?? claimed?.changes ?? 0) > 0;
  }
  async function usedToday() {
    const row = await safe(() => sqlGet("SELECT count FROM ai_advisor_usage WHERE day = ?", [today()]), null);
    return Number(row?.count) || 0;
  }

  async function callModel(config, messages) {
    const response = await fetch(`${config.base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, messages, temperature: 0.5, max_tokens: 1400 }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!response.ok) {
      const error = new Error(`ai_http_${response.status}`);
      error.status = response.status;
      throw error;
    }
    const json = await response.json();
    return String(json?.choices?.[0]?.message?.content || "");
  }

  async function handleStatus(req, res) {
    const config = getConfig();
    await deps.ensureTables();
    return sendJson(res, 200, { ok: true, enabled: config.enabled, model: config.enabled ? config.model : null, dailyLimit: config.dailyLimit, usedToday: await usedToday() });
  }

  async function handleAsk(req, res, admin) {
    const config = getConfig();
    if (!config.enabled) return sendJson(res, 503, { ok: false, error: "ai_disabled", message: "Le conseiller IA n'est pas activé. Ajoute AI_PROVIDER et AI_API_KEY dans Render." });
    const body = await readBody(req);
    const message = clip(body?.message, MAX_MESSAGE);
    if (message.length < 3) return sendJson(res, 400, { ok: false, error: "invalid_message", message: "Écris ta question (3 caractères minimum)." });
    const history = (Array.isArray(body?.history) ? body.history : []).slice(-6)
      .filter((turn) => turn && (turn.role === "user" || turn.role === "assistant"))
      .map((turn) => ({ role: turn.role, content: clip(turn.content, turn.role === "assistant" ? 2500 : MAX_MESSAGE) }))
      .filter((turn) => turn.content);
    const key = admin.user?.email || admin.user?.id || "token";
    const cutoff = Date.now() - 60_000;
    while (recent.length && recent[0].at < cutoff) recent.shift();
    if (recent.filter((entry) => entry.key === key).length >= 6) return sendJson(res, 429, { ok: false, error: "rate_limited", message: "Doucement : réessaie dans une minute." });
    if (!(await takeQuota(config))) return sendJson(res, 429, { ok: false, error: "daily_limit", message: "Limite de messages atteinte pour aujourd'hui. Elle se réinitialise demain." });
    recent.push({ key, at: Date.now() });

    const context = await buildContext();
    const messages = [
      { role: "system", content: `${buildSystemPrompt()}\n\nDonnées actuelles du site (agrégées, sans données personnelles) :\n${JSON.stringify(context)}` },
      ...history,
      { role: "user", content: message },
    ];
    let text;
    try {
      text = await callModel(config, messages);
    } catch (error) {
      deps.log?.("ai-advisor", `appel IA échoué (${error.message})`);
      const message2 = error.status === 401 || error.status === 403 ? "La clé IA est refusée. Vérifie AI_API_KEY dans Render."
        : error.status === 429 ? "Le service IA gratuit est saturé. Réessaie dans un instant."
        : "Le service IA ne répond pas. Réessaie dans un instant.";
      return sendJson(res, 502, { ok: false, error: "ai_unavailable", message: message2 });
    }
    const parsed = parseAdvisorReply(text, context.products.map((p) => p.id));
    if (!parsed.answer && !parsed.proposals.length) return sendJson(res, 502, { ok: false, error: "ai_empty", message: "L'IA n'a rien renvoyé d'utile. Reformule ta question." });
    await deps.logAdminAction?.(req, admin, "ai_advisor_ask", null, { question: message.slice(0, 200), proposals: parsed.proposals.length });
    return sendJson(res, 200, { ok: true, answer: parsed.answer, proposals: parsed.proposals, usedToday: await usedToday(), dailyLimit: config.dailyLimit });
  }

  return {
    async handle(req, res, url) {
      const path = url.pathname;
      if (path !== "/api/admin/v2/ai/status" && path !== "/api/admin/v2/ai/ask") return false;
      const admin = await deps.requireAdmin(req);
      if (!admin.ok) { sendJson(res, admin.status || 401, admin); return true; }
      if (path.endsWith("/status")) {
        if (req.method !== "GET") { sendJson(res, 405, { ok: false, error: "method_not_allowed" }); return true; }
        await handleStatus(req, res);
        return true;
      }
      if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "method_not_allowed" }); return true; }
      await deps.ensureTables();
      await handleAsk(req, res, admin);
      return true;
    },
  };
}
