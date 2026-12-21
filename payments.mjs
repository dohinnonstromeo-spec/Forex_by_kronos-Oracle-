// Commandes, paiement et licences MT5.
//
// Ce module ne connaît ni le serveur HTTP ni la base de données : server.mjs lui
// passe ses fonctions (sqlRun, requireAdmin...) via createPaymentRoutes(). Le
// service de paiement est choisi dans payment-providers.mjs (PAYMENT_PROVIDER).
//
// Circuit complet :
//   1. Le membre connecté appelle POST /api/payments/checkout.
//   2. Une commande « pending » est créée, puis le provider renvoie soit un lien de
//      paiement (mode redirect), soit des instructions (mode manual).
//   3. Le paiement est confirmé par le webhook signé (POST /api/payments/webhook)
//      ou, en mode manuel, par l'admin (POST /api/admin/orders/mark-paid).
//   4. La commande est « livrée » une seule fois : activation Premium, ou création
//      d'une licence MT5 en brouillon que l'admin complète (comptes + expiration).

import { randomBytes } from "node:crypto";
import { resolvePaymentProvider, resolveSupportUrl } from "./payment-providers.mjs";
import { validateLicenceInput, buildLicenceConfig, licenceConfigFilename } from "./licences.mjs";
import { convertXofToUsd, createUsdXofRateService } from "./currency.mjs";

const PRODUCT_DEFINITIONS = {
  premium_monthly: {
    id: "premium_monthly",
    kind: "premium",
    label: "Oracle Forex Premium (30 jours)",
    amount: 6550, // ≈ 9,99 € (1 € = 655,957 FCFA)
    currency: "XOF",
    days: 30,
  },
  smc_license: {
    id: "smc_license",
    kind: "smc_license",
    label: "Advanced SMC Suite — licence 2 comptes MT5",
    amount: 19900,
    currency: "XOF",
  },
};

// Prix modifiables sans toucher au code : PAYMENT_PRICE_PREMIUM_MONTHLY,
// PAYMENT_CURRENCY_PREMIUM_MONTHLY, PAYMENT_PRICE_SMC_LICENSE, etc.
export function resolveProducts(env = {}) {
  const products = {};
  for (const [id, base] of Object.entries(PRODUCT_DEFINITIONS)) {
    const suffix = id.toUpperCase();
    const price = Number(env[`PAYMENT_PRICE_${suffix}`]);
    const currency = String(env[`PAYMENT_CURRENCY_${suffix}`] || "").trim().toUpperCase();
    products[id] = {
      ...base,
      amount: Number.isFinite(price) && price > 0 ? price : base.amount,
      currency: /^[A-Z]{3}$/.test(currency) ? currency : base.currency,
    };
  }
  return products;
}

// Tables créées au démarrage par server.mjs (et par les tests), au même endroit que
// le reste du schéma : une seule définition, pas de copie à tenir à jour.
export const PAYMENT_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS payment_webhook_log (
    id text PRIMARY KEY,
    received_at text NOT NULL,
    provider text,
    result text NOT NULL,
    http_status integer,
    order_id text,
    body text
  )`,
  "CREATE INDEX IF NOT EXISTS idx_payment_webhook_log_received ON payment_webhook_log (received_at)",
  `CREATE TABLE IF NOT EXISTS payment_orders (
    id text PRIMARY KEY,
    user_id text NOT NULL,
    product text NOT NULL,
    amount real NOT NULL,
    currency text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    provider text NOT NULL,
    provider_ref text,
    checkout_url text,
    original_amount_xof real,
    payment_amount_usd real,
    payment_currency text,
    exchange_rate real,
    exchange_rate_source text,
    exchange_rate_timestamp text,
    meta text NOT NULL DEFAULT '{}',
    created_at text NOT NULL,
    updated_at text NOT NULL,
    paid_at text,
    fulfilled_at text
  )`,
  `CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders(status, created_at)`,
  `CREATE TABLE IF NOT EXISTS catalog_products (
    id text PRIMARY KEY, label text NOT NULL, description text NOT NULL DEFAULT '',
    kind text NOT NULL, days integer NOT NULL DEFAULT 0, amount real NOT NULL,
    currency text NOT NULL, active integer NOT NULL DEFAULT 1, sort integer NOT NULL DEFAULT 0,
    compare_at real,
    created_at text NOT NULL, updated_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS promos (
    id text PRIMARY KEY, code text UNIQUE, mode text NOT NULL, type text NOT NULL,
    value real NOT NULL, products text NOT NULL DEFAULT '[]', starts_at text, ends_at text,
    max_uses integer NOT NULL DEFAULT 0, used integer NOT NULL DEFAULT 0,
    banner text NOT NULL DEFAULT '', active integer NOT NULL DEFAULT 1,
    created_at text NOT NULL, updated_at text NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS campaigns (
    id text PRIMARY KEY, name text NOT NULL, theme text NOT NULL, pill text NOT NULL DEFAULT '',
    title text NOT NULL, highlight text NOT NULL DEFAULT '', text text NOT NULL DEFAULT '',
    cta_label text NOT NULL DEFAULT '', cta_href text NOT NULL DEFAULT '/#pricing', badge text NOT NULL DEFAULT '',
    starts_at text, ends_at text, promo_id text, enabled integer NOT NULL DEFAULT 0,
    show_cards integer NOT NULL DEFAULT 1, created_at text NOT NULL, updated_at text NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_campaigns_active ON campaigns(enabled, starts_at, ends_at)`,
  `CREATE TABLE IF NOT EXISTS promo_redemptions (
    id text PRIMARY KEY, promo_id text NOT NULL, user_id text NOT NULL,
    order_id text NOT NULL UNIQUE, created_at text NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_promos_active ON promos(active, mode, starts_at, ends_at)`,
  `CREATE TABLE IF NOT EXISTS admin_notifications (
    id text PRIMARY KEY, at text NOT NULL, kind text NOT NULL, target text, detail text
  )`,
  `CREATE TABLE IF NOT EXISTS mt5_licenses (
    id text PRIMARY KEY,
    order_id text,
    user_id text,
    customer_name text NOT NULL,
    whatsapp text NOT NULL DEFAULT '',
    account_1 text,
    account_2 text,
    expires_on text,
    status text NOT NULL DEFAULT 'draft',
    created_at text NOT NULL,
    updated_at text NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_mt5_licenses_user ON mt5_licenses(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_mt5_licenses_order ON mt5_licenses(order_id)`,
];

const PENDING_REUSE_MS = 30 * 60 * 1000;
const MAX_PENDING_PER_HOUR = 5;
const WEBHOOK_MAX_BYTES = 64 * 1024;

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return `${prefix}_${randomBytes(8).toString("hex")}`;
}

function changed(result) {
  return Number(result?.rowCount ?? result?.changes ?? 0) > 0;
}

function parseMeta(text) {
  try {
    const value = JSON.parse(text || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function redactWebhookPayload(rawBody) {
  try {
    const value = JSON.parse(rawBody);
    const clean = (item, key = "", depth = 0) => {
      if (/(key|token|secret|password|signature|authorization|credential|auth)/i.test(key)) return "[REDACTED]";
      if (depth > 8) return "[TRUNCATED]";
      if (typeof item === "string") return item.slice(0, 1000);
      if (Array.isArray(item)) return item.slice(0, 50).map((entry) => clean(entry, "", depth + 1));
      if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).slice(0, 80).map(([k, v]) => [k.slice(0, 100), clean(v, k, depth + 1)]));
      return item;
    };
    return JSON.stringify(clean(value)).slice(0, 8000);
  } catch {
    return "[invalid or non-JSON body omitted]";
  }
}

function parseJsonArray(text) {
  try { const value = JSON.parse(text || "[]"); return Array.isArray(value) ? value : []; } catch { return []; }
}

function boolColumn(value) { return Boolean(Number(value)); }

// Types de livraison. Le pack livre l'abonnement Premium ET la licence MT5.
const PACK_KIND = "pack_premium_smc";
const PREMIUM_KINDS = new Set(["premium_days", "premium", PACK_KIND]);
const LICENCE_KINDS = new Set(["mt5_license", "smc_license", PACK_KIND]);
// Page qui suit la commande : l'abonnement a sa page, la licence SMC et le pack ont la leur.
function returnPageForKind(kind) { return LICENCE_KINDS.has(kind) ? "/indicateur-smc" : "/paiement"; }

function catalogProduct(row) {
  return {
    id: row.id, label: row.label, description: row.description || "", kind: row.kind,
    days: Number(row.days) || 0, amount: Number(row.amount), currency: row.currency,
    active: boolColumn(row.active), sort: Number(row.sort) || 0,
    compareAt: row.compare_at === null || row.compare_at === undefined || !(Number(row.compare_at) > 0) ? null : Number(row.compare_at),
  };
}

function catalogPromo(row) {
  return {
    id: row.id, code: row.code || "", mode: row.mode, type: row.type, value: Number(row.value),
    products: parseJsonArray(row.products), startsAt: row.starts_at || null, endsAt: row.ends_at || null,
    maxUses: Number(row.max_uses) || 0, used: Number(row.used) || 0,
    banner: row.banner || "", active: boolColumn(row.active),
  };
}

function promoIsAvailable(promo, productId, timestamp = Date.now()) {
  if (!promo.active || (promo.mode !== "auto" && promo.mode !== "code")) return false;
  if (promo.startsAt && new Date(promo.startsAt).getTime() > timestamp) return false;
  if (promo.endsAt && new Date(promo.endsAt).getTime() <= timestamp) return false;
  if (promo.maxUses > 0 && promo.used >= promo.maxUses) return false;
  return !promo.products.length || promo.products.includes(productId);
}

function promoDiscount(amount, currency, promo) {
  const discountRaw = promo.type === "percent" ? amount * promo.value / 100 : promo.value;
  const precision = currency === "JPY" || currency === "XOF" ? 0 : 2;
  const scale = 10 ** precision;
  const discount = Math.round(discountRaw * scale) / scale;
  const finalAmount = Math.round((amount - discount) * scale) / scale;
  if (!Number.isFinite(finalAmount) || discount <= 0 || finalAmount < 1) return null;
  return { discount, finalAmount };
}

function publicOrder(row) {
  return {
    id: row.id,
    product: row.product,
    amount: Number(row.amount),
    currency: row.currency,
    originalAmountXof: row.original_amount_xof == null
      ? (String(row.currency).toUpperCase() === "XOF" ? Number(row.amount) : null)
      : Number(row.original_amount_xof),
    paymentAmountUsd: row.payment_amount_usd == null ? null : Number(row.payment_amount_usd),
    paymentCurrency: row.payment_currency || null,
    exchangeRate: row.exchange_rate == null ? null : Number(row.exchange_rate),
    exchangeRateSource: row.exchange_rate_source || null,
    exchangeRateTimestamp: row.exchange_rate_timestamp || null,
    status: row.status,
    provider: row.provider,
    createdAt: row.created_at,
    paidAt: row.paid_at || null,
    fulfilledAt: row.fulfilled_at || null,
  };
}

function publicLicence(row) {
  return {
    id: row.id,
    orderId: row.order_id || null,
    userId: row.user_id || null,
    userEmail: row.user_email || null,
    customerName: row.customer_name,
    whatsapp: row.whatsapp || "",
    account1: row.account_1 || null,
    account2: row.account_2 || null,
    expiresOn: row.expires_on || null,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function readRawBody(req, maxBytes = WEBHOOK_MAX_BYTES) {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    const error = new Error("body_too_large");
    error.status = 413;
    throw error;
  }
  const chunks = [];
  let total = 0;
  const timer = setTimeout(() => req.destroy(new Error("body_timeout")), 10_000);
  timer.unref?.();
  try {
    for await (const chunk of req) {
      total += chunk.length;
      if (total > maxBytes) {
        const error = new Error("body_too_large");
        error.status = 413;
        throw error;
      }
      chunks.push(chunk);
    }
  } finally {
    clearTimeout(timer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// deps : { env, sqlRun, sqlGet, sqlAll, ensureTables, sendJson, readBody,
//          requireAdmin, currentSession, activatePremium, publicOrigin, log }
export function createPaymentRoutes(deps) {
  const { sqlRun, sqlGet, sqlAll, sendJson } = deps;
  const getProvider = () => resolvePaymentProvider(deps.env);
  const usdXofRateService = deps.usdXofRateService || createUsdXofRateService();
  const PRODUCT_CACHE_MS = 5000;
  let productCache = null;
  let productCacheUntil = 0;
  let seedPromise = null;
  const promoFallbackLimits = new Map();
  const claimFallbackLimits = new Map();
  const adminFinanceFallbackLimits = new Map();

  async function ensureCatalogSeed() {
    if (seedPromise) return seedPromise;
    seedPromise = (async () => {
      const count = await sqlGet("SELECT COUNT(*) AS n FROM catalog_products");
      if (Number(count?.n || 0) > 0) {
        // Ancien tarif par défaut jamais modifié (9,99 EUR) : converti en FCFA, seule devise acceptée
        // par le paiement iKeePay. Un prix déjà changé dans l'admin n'est pas touché.
        await sqlRun("UPDATE catalog_products SET amount = ?, currency = 'XOF', updated_at = ? WHERE id = 'premium_monthly' AND currency = 'EUR' AND amount = 9.99", [6550, nowIso()]);
        return;
      }
      const stamp = nowIso();
      const legacy = resolveProducts(deps.env);
      for (const [index, item] of Object.values(legacy).entries()) {
        const kind = item.id === "premium_monthly" ? "premium_days" : item.id === "smc_license" ? "mt5_license" : "manual";
        await sqlRun(`INSERT INTO catalog_products (id,label,description,kind,days,amount,currency,active,sort,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,1,?,?,?) ON CONFLICT (id) DO NOTHING`,
        [item.id, item.label, "", kind, Number(item.days) || 0, item.amount, item.currency, index, stamp, stamp]);
      }
    })();
    try { await seedPromise; } catch (error) { seedPromise = null; throw error; }
  }

  async function getCatalogProducts({ refresh = false, includeInactive = false } = {}) {
    await ensureCatalogSeed();
    const now = Date.now();
    if (!refresh && productCache && now < productCacheUntil) {
      return includeInactive ? productCache : productCache.filter((item) => item.active);
    }
    const rows = await sqlAll("SELECT * FROM catalog_products ORDER BY sort,id");
    productCache = rows.map(catalogProduct);
    productCacheUntil = now + PRODUCT_CACHE_MS;
    return includeInactive ? productCache : productCache.filter((item) => item.active);
  }

  async function getCatalogPromos() {
    const rows = await sqlAll("SELECT * FROM promos ORDER BY created_at,id");
    return rows.map(catalogPromo);
  }

  async function withTransaction(work) {
    if (typeof deps.withTransaction === "function") return deps.withTransaction(work);
    await sqlRun("BEGIN IMMEDIATE");
    try { const result = await work({ run: sqlRun, get: sqlGet, all: sqlAll }); await sqlRun("COMMIT"); return result; }
    catch (error) { try { await sqlRun("ROLLBACK"); } catch {} throw error; }
  }

  function encodeOrderCursor(row) {
    return Buffer.from(JSON.stringify({ createdAt: row.created_at, id: row.id }), "utf8").toString("base64url");
  }

  function decodeOrderCursor(value) {
    if (typeof value !== "string" || value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
      const createdAt = typeof parsed.createdAt === "string" ? parsed.createdAt : "";
      const id = typeof parsed.id === "string" ? parsed.id : "";
      if (!Number.isFinite(Date.parse(createdAt)) || !id || id.length > 128 || /[\u0000-\u001f]/.test(id)) return null;
      return { createdAt, id };
    } catch { return null; }
  }

  function orderAuditSummary(row) {
    if (!row) return null;
    return { id: row.id, status: row.status, amount: Number(row.amount), currency: row.currency, provider: row.provider, paidAt: row.paid_at || null, fulfilledAt: row.fulfilled_at || null };
  }

  function licenceAuditSummary(row) {
    if (!row) return null;
    return {
      id: row.id, orderId: row.order_id || null, userEmail: row.user_email || null,
      customerName: row.customer_name, accountCount: [row.account_1, row.account_2].filter(Boolean).length,
      expiresOn: row.expires_on || null, status: row.status,
    };
  }

  async function logAdminAction(req, admin, action, target, before, after) {
    await deps.logAdminAction?.(req, admin, action, target, { before: before ?? null, after: after ?? null });
  }

  async function applyPromotion(product, promo) {
    if (!promo || !promoIsAvailable(promo, product.id)) return null;
    const discount = promoDiscount(product.amount, product.currency, promo);
    return discount ? { promo, ...discount } : null;
  }

  async function activeAutomaticPromotion(product) {
    const promos = (await getCatalogPromos()).filter((promo) => promo.mode === "auto" && promoIsAvailable(promo, product.id));
    return promos.map((promo) => applyPromotion(product, promo)).filter(Boolean)
      .sort((a, b) => b.discount - a.discount)[0] || null;
  }

  async function rateLimitPromoCheck(req) {
    if (typeof deps.consumePromoAttempt === "function") return deps.consumePromoAttempt(req);
    const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim().slice(0, 64);
    const now = Date.now();
    let entry = promoFallbackLimits.get(ip);
    if (!entry || now - entry.startedAt >= 10 * 60_000) entry = { startedAt: now, count: 0 };
    entry.count += 1; promoFallbackLimits.set(ip, entry);
    if (promoFallbackLimits.size > 5000) for (const [key, value] of promoFallbackLimits) if (now - value.startedAt >= 10 * 60_000) promoFallbackLimits.delete(key);
    return { ok: entry.count <= 8, retryAfterSeconds: Math.max(1, Math.ceil((entry.startedAt + 10 * 60_000 - now) / 1000)) };
  }

  async function rateLimitPaymentClaim(req, userId) {
    if (typeof deps.consumePaymentClaimAttempt === "function") return deps.consumePaymentClaimAttempt(req, userId);
    const now = Date.now();
    const key = String(userId || "unknown").slice(0, 180);
    let entry = claimFallbackLimits.get(key);
    if (!entry || now - entry.startedAt >= 10 * 60_000) {
      if (claimFallbackLimits.size >= 10_000) {
        for (const [oldKey, oldEntry] of claimFallbackLimits) if (now - oldEntry.startedAt >= 10 * 60_000) claimFallbackLimits.delete(oldKey);
      }
      if (!claimFallbackLimits.has(key) && claimFallbackLimits.size >= 10_000) return { ok: false, retryAfterSeconds: 600 };
      entry = { startedAt: now, count: 0 };
    }
    entry.count += 1;
    claimFallbackLimits.set(key, entry);
    return { ok: entry.count <= 5, retryAfterSeconds: Math.max(1, Math.ceil((entry.startedAt + 10 * 60_000 - now) / 1000)) };
  }

  async function recordPromoRedemption(order) {
    const promoId = parseMeta(order.meta).promoId;
    if (!promoId) return;
    const stamp = nowIso();
    await withTransaction(async (tx) => {
      const result = await tx.run(`INSERT INTO promo_redemptions (id,promo_id,user_id,order_id,created_at)
        VALUES (?,?,?,?,?) ON CONFLICT (order_id) DO NOTHING`, [newId("prm"), promoId, order.user_id, order.id, stamp]);
      if (changed(result)) await tx.run("UPDATE promos SET used = used + 1, updated_at = ? WHERE id = ?", [stamp, promoId]);
    });
  }

  async function fulfilOrder(order) {
    // « Réservation » atomique : une commande n'est livrée qu'une seule fois même si
    // le webhook arrive deux fois ou si l'admin clique en même temps.
    const claim = await sqlRun(
      "UPDATE payment_orders SET fulfilled_at = ?, updated_at = ? WHERE id = ? AND status = 'paid' AND fulfilled_at IS NULL",
      [nowIso(), nowIso(), order.id],
    );
    if (!changed(claim)) return { fulfilled: false, reason: "already_fulfilled" };
    const meta = parseMeta(order.meta);
    const product = (await getCatalogProducts({ includeInactive: true })).find((item) => item.id === order.product);
    const deliveryKind = meta.deliveryKind || product?.kind;
    const deliveryDays = Number(meta.deliveryDays ?? product?.days) || 0;
    try {
      if (PREMIUM_KINDS.has(deliveryKind) || LICENCE_KINDS.has(deliveryKind)) {
        // Licence d'abord (idempotente), Premium en dernier : si une étape échoue et que la
        // livraison est rejouée, le Premium n'est jamais accordé deux fois.
        if (LICENCE_KINDS.has(deliveryKind)) {
          const existing = await sqlGet("SELECT id FROM mt5_licenses WHERE order_id = ?", [order.id]);
          if (!existing) {
            const user = await sqlGet("SELECT name FROM users WHERE id = ?", [order.user_id]);
            const stamp = nowIso();
            await sqlRun(
              `INSERT INTO mt5_licenses (id, order_id, user_id, customer_name, whatsapp, status, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`,
              [newId("lic"), order.id, order.user_id, user?.name || "Client", String(meta.whatsapp || ""), stamp, stamp],
            );
          }
        }
        if (PREMIUM_KINDS.has(deliveryKind)) {
          if (deliveryDays < 1) throw new Error("invalid_premium_delivery_days");
          await deps.activatePremium(order.user_id, deliveryDays, "payment");
        }
      } else if (deliveryKind === "manual") {
        const user = await sqlGet("SELECT email FROM users WHERE id = ?", [order.user_id]);
        await sqlRun("INSERT INTO admin_notifications (id,at,kind,target,detail) VALUES (?,?,?,?,?)",
          [newId("adn"), nowIso(), "manual_payment_delivery", user?.email || order.user_id, JSON.stringify({ orderId: order.id, productId: order.product })]);
      } else {
        throw new Error("unknown_product_delivery_kind");
      }
      return { fulfilled: true, product: order.product };
    } catch (error) {
      // On libère la réservation : le prochain webhook (ou l'admin) pourra réessayer.
      await sqlRun("UPDATE payment_orders SET fulfilled_at = NULL WHERE id = ?", [order.id]);
      deps.log?.("payments-fulfil", `livraison de la commande ${order.id} échouée (${error.message})`);
      throw error;
    }
  }

  async function markPaidAndFulfil(orderId, providerRef = null) {
    const stamp = nowIso();
    const update = await sqlRun(
      "UPDATE payment_orders SET status = 'paid', paid_at = ?, updated_at = ?, provider_ref = COALESCE(?, provider_ref) WHERE id = ? AND status IN ('pending', 'review')",
      [stamp, stamp, providerRef || null, orderId],
    );
    const order = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId]);
    if (!order) return { ok: false, status: 404, error: "order_not_found" };
    if (order.status !== "paid") return { ok: false, status: 409, error: "order_not_payable", orderStatus: order.status };
    await recordPromoRedemption(order);
    const delivery = await fulfilOrder(order);
    return { ok: true, alreadyPaid: !changed(update), ...delivery, order: publicOrder(await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId])) };
  }

  async function adminGuard(req, res) {
    const admin = await deps.requireAdmin(req);
    if (!admin.ok) {
      sendJson(res, admin.status, admin);
      return false;
    }
    const now = Date.now();
    let rate;
    if (typeof deps.consumeAdminFinanceAttempt === "function") rate = await deps.consumeAdminFinanceAttempt(req, admin);
    else {
      const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim().slice(0, 64);
      const key = `${ip}:${admin.user?.id || admin.user?.email || admin.via || "admin"}`;
      let entry = adminFinanceFallbackLimits.get(key);
      if (!entry || now - entry.startedAt >= 60_000) entry = { startedAt: now, count: 0 };
      entry.count += 1; adminFinanceFallbackLimits.set(key, entry);
      if (adminFinanceFallbackLimits.size > 5000) for (const [k, value] of adminFinanceFallbackLimits) if (now - value.startedAt >= 60_000) adminFinanceFallbackLimits.delete(k);
      rate = { ok: entry.count <= 120, retryAfterSeconds: Math.max(1, Math.ceil((entry.startedAt + 60_000 - now) / 1000)) };
    }
    if (!rate?.ok) {
      sendJson(res, 429, { ok: false, error: "admin_finance_rate_limited", retryAfterSeconds: Number(rate?.retryAfterSeconds) || 60 });
      return false;
    }
    return admin;
  }

  async function handleCheckout(req, res) {
    let session = await deps.currentSession(req);
    const body = await deps.readBody(req);
    const products = await getCatalogProducts();
    const product = products.find((item) => item.id === String(body?.product || ""));
    if (!product) return sendJson(res, 400, { ok: false, error: "unknown_product" });
    if (!session?.user && product.id === "smc_license" && typeof deps.currentAdminSession === "function") {
      const adminSession = await deps.currentAdminSession(req);
      const adminId = String(adminSession?.user?.id || "");
      const adminUser = adminId ? await sqlGet("SELECT id,name,email,plan,premium_until FROM users WHERE id = ?", [adminId]) : null;
      if (adminUser && String(adminUser.email || "").toLowerCase() === String(adminSession.user.email || "").toLowerCase()) session = { user: adminUser };
    }
    if (!session?.user) return sendJson(res, 401, { ok: false, error: "login_required", message: "Connecte-toi pour continuer." });

    let appliedPromo = null;
    const promoCode = String(body?.promoCode || "").trim().toUpperCase().slice(0, 32);
    if (promoCode) {
      const promo = (await getCatalogPromos()).find((item) => item.mode === "code" && item.code === promoCode);
      appliedPromo = promo ? await applyPromotion(product, promo) : null;
      if (!appliedPromo) return sendJson(res, 400, { ok: false, error: "invalid_promo_code", message: "Ce code est invalide ou indisponible pour ce service." });
    } else {
      appliedPromo = await activeAutomaticPromotion(product);
    }
    const baseAmount = Number(product.amount);
    const finalAmount = appliedPromo?.finalAmount ?? baseAmount;
    const discount = appliedPromo?.discount ?? 0;

    const provider = getProvider();
    if (!provider.isConfigured()) {
      return sendJson(res, 503, { ok: false, error: "payment_unavailable", message: "Le paiement en ligne n'est pas encore disponible." });
    }
    if (provider.mode === "inline" && (String(product.currency).toUpperCase() !== "XOF" || !Number.isSafeInteger(finalAmount) || finalAmount < 1)) {
      return sendJson(res, 503, { ok: false, error: "payment_configuration_invalid", message: "Le paiement iKeePay exige un tarif entier configuré en XOF." });
    }

    const meta = {
      baseAmount, discount, finalAmount, currency: product.currency,
      promoCode: appliedPromo?.promo.mode === "code" ? appliedPromo.promo.code : null,
      promoId: appliedPromo?.promo.id || null,
      deliveryKind: product.kind,
      deliveryDays: product.days,
    };
    if (LICENCE_KINDS.has(product.kind)) {
      const whatsapp = typeof body.whatsapp === "string" ? body.whatsapp.trim() : "";
      if (whatsapp) {
        if (!/^[+0-9 ()-]{8,25}$/.test(whatsapp)) {
          return sendJson(res, 400, { ok: false, error: "invalid_whatsapp", message: "Indique un numéro WhatsApp valide." });
        }
        meta.whatsapp = whatsapp;
      }
    }

    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const recent = await sqlGet(
      "SELECT COUNT(*) AS n FROM payment_orders WHERE user_id = ? AND status = 'pending' AND created_at >= ?",
      [session.user.id, hourAgo],
    );
    if (Number(recent?.n || 0) >= MAX_PENDING_PER_HOUR) {
      return sendJson(res, 429, { ok: false, error: "too_many_pending_orders", message: "Trop de commandes en attente. Réessaie plus tard." });
    }

    // Même membre, même produit, commande encore fraîche : on la réutilise au lieu
    // d'en empiler une nouvelle à chaque clic.
    const reuseSince = new Date(Date.now() - PENDING_REUSE_MS).toISOString();
    const pendingOrder = await sqlGet(
      "SELECT * FROM payment_orders WHERE user_id = ? AND product = ? AND status = 'pending' AND provider = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
      [session.user.id, product.id, provider.name, reuseSince],
    );
    const existingMeta = parseMeta(pendingOrder?.meta);
    let existing = pendingOrder && existingMeta.promoId === meta.promoId && existingMeta.promoCode === meta.promoCode
      && Math.abs(Number(pendingOrder.amount) - finalAmount) < 0.001 ? pendingOrder : null;
    // An old XOF inline URL cannot be reused after switching iKeePay to USD.
    // Keep that historical order untouched and create a fresh, snapshotted order.
    if (provider.mode === "inline" && existing
      && (String(existing.payment_currency || "").toUpperCase() !== "USD"
        || !Number.isFinite(Number(existing.payment_amount_usd)) || Number(existing.payment_amount_usd) <= 0
        || Number(existing.original_amount_xof) !== Number(existing.amount)
        || !Number.isFinite(Number(existing.exchange_rate)) || Number(existing.exchange_rate) <= 0
        || !String(existing.exchange_rate_source || "").trim()
        || !Number.isFinite(Date.parse(existing.exchange_rate_timestamp || "")))) {
      existing = null;
    }
    if (existing && ["redirect", "inline"].includes(provider.mode) && existing.checkout_url) {
      if (provider.mode === "inline") {
        deps.log?.("payments-checkout", JSON.stringify({ event: "checkout_reused", ref: existing.id, provider: provider.name, originalAmountXof: Number(existing.original_amount_xof ?? existing.amount), paymentAmountUsd: Number(existing.payment_amount_usd), paymentCurrency: existing.payment_currency, exchangeRate: Number(existing.exchange_rate), exchangeRateSource: existing.exchange_rate_source, exchangeRateTimestamp: existing.exchange_rate_timestamp }));
        return sendJson(res, 200, { ok: true, mode: "inline", ref: existing.id, amount: Number(existing.amount), currency: existing.currency, paymentAmountUsd: Number(existing.payment_amount_usd), paymentCurrency: existing.payment_currency, exchangeRate: Number(existing.exchange_rate), exchangeRateSource: existing.exchange_rate_source, exchangeRateTimestamp: existing.exchange_rate_timestamp, payment_url: existing.checkout_url, page: returnPageForKind(product.kind), reused: true });
      }
      return sendJson(res, 200, { ok: true, orderId: existing.id, mode: "redirect", url: existing.checkout_url, reused: true });
    }

    let exchangeSnapshot = null;
    let paymentAmountUsd = null;
    if (provider.mode === "inline") {
      try {
        if (String(product.currency).toUpperCase() !== "XOF" || !Number.isSafeInteger(finalAmount) || finalAmount < 1) throw new Error("xof_product_required");
        exchangeSnapshot = await usdXofRateService.getCurrentExchangeRate();
        paymentAmountUsd = convertXofToUsd(finalAmount, exchangeSnapshot.usdPerXof);
        if (!(paymentAmountUsd > 0)) throw new Error("usd_amount_below_cent");
      } catch {
        return sendJson(res, 503, { ok: false, error: "payment_conversion_unavailable", message: "Le taux de change USD/XOF est indisponible ou périmé. Le paiement n'a pas été créé; réessaie plus tard." });
      }
    }

    const order = existing || {
      id: newId("ord"),
      user_id: session.user.id,
      product: product.id,
      amount: finalAmount,
      currency: product.currency,
      provider: provider.name,
      original_amount_xof: String(product.currency).toUpperCase() === "XOF" ? finalAmount : null,
      payment_amount_usd: paymentAmountUsd,
      payment_currency: provider.mode === "inline" ? "USD" : product.currency,
      exchange_rate: exchangeSnapshot?.usdPerXof ?? null,
      exchange_rate_source: exchangeSnapshot?.source ?? null,
      exchange_rate_timestamp: exchangeSnapshot?.publishedAt ?? null,
    };
    if (!existing) {
      const stamp = nowIso();
      await sqlRun(
        `INSERT INTO payment_orders (id, user_id, product, amount, currency, status, provider, original_amount_xof, payment_amount_usd, payment_currency, exchange_rate, exchange_rate_source, exchange_rate_timestamp, meta, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [order.id, order.user_id, order.product, order.amount, order.currency, order.provider, order.original_amount_xof, order.payment_amount_usd, order.payment_currency, order.exchange_rate, order.exchange_rate_source, order.exchange_rate_timestamp, JSON.stringify(meta), stamp, stamp],
      );
    }

    const origin = deps.publicOrigin(req);
    try {
      const checkout = await provider.createCheckout({
        order: provider.mode === "inline" ? { ...order, amount: paymentAmountUsd, currency: "USD" } : order,
        product,
        user: session.user,
        returnUrl: provider.mode === "inline"
          ? `${origin}${returnPageForKind(product.kind)}?ref=${encodeURIComponent(order.id)}`
          : `${origin}${returnPageForKind(product.kind)}?commande=${encodeURIComponent(order.id)}`,
        callbackUrl: `${origin}/api/payments/webhook`,
      });
      if (provider.mode === "inline") {
        await sqlRun("UPDATE payment_orders SET checkout_url = ?, updated_at = ? WHERE id = ?", [checkout.url, nowIso(), order.id]);
        let checkoutTarget = null;
        try { const target = new URL(checkout.url); checkoutTarget = { origin: target.origin, path: target.pathname, parameterNames: [...target.searchParams.keys()] }; } catch { checkoutTarget = { invalid: true }; }
        deps.log?.("payments-checkout", JSON.stringify({ event: "checkout_created", ref: order.id, provider: provider.name, originalAmountXof: Number(order.original_amount_xof), paymentAmountUsd, paymentCurrency: "USD", exchangeRate: exchangeSnapshot.usdPerXof, exchangeRateSource: exchangeSnapshot.source, exchangeRateTimestamp: exchangeSnapshot.publishedAt, checkoutTarget }));
        return sendJson(res, 200, { ok: true, mode: "inline", ref: order.id, amount: Number(order.amount), currency: order.currency, paymentAmountUsd, paymentCurrency: "USD", exchangeRate: exchangeSnapshot.usdPerXof, exchangeRateSource: exchangeSnapshot.source, exchangeRateTimestamp: exchangeSnapshot.publishedAt, payment_url: checkout.url, page: returnPageForKind(product.kind) });
      }
      if (provider.mode === "redirect") {
        await sqlRun("UPDATE payment_orders SET checkout_url = ?, provider_ref = COALESCE(?, provider_ref), updated_at = ? WHERE id = ?", [checkout.url, checkout.providerRef || null, nowIso(), order.id]);
        return sendJson(res, 200, { ok: true, orderId: order.id, mode: "redirect", url: checkout.url });
      }
      return sendJson(res, 200, { ok: true, orderId: order.id, mode: "manual", instructions: checkout.instructions, contact: checkout.contact || null });
    } catch (error) {
      await sqlRun("UPDATE payment_orders SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'", [nowIso(), order.id]);
      if (provider.mode === "inline") {
        deps.log?.("payments-checkout", JSON.stringify({ event: "checkout_failed", ref: order.id, provider: provider.name, code: "provider_error" }));
        return sendJson(res, 502, { ok: false, error: "payment_provider_error", message: "Le service de paiement ne répond pas. Réessaie dans un instant.", ref: order.id });
      }
      deps.log?.("payments-checkout", `création du paiement échouée (${error.message})`);
      return sendJson(res, 502, { ok: false, error: "payment_provider_error", message: "Le service de paiement ne répond pas. Réessaie dans un instant." });
    }
  }

  async function handleWebhook(req, res, url) {
    const provider = getProvider();
    if (provider.mode === "manual") return sendJson(res, 404, { ok: false, error: "webhook_disabled" });
    let rawBody;
    try {
      rawBody = await readRawBody(req);
    } catch (error) {
      return sendJson(res, error.status || 400, { ok: false, error: error.message || "invalid_body" });
    }
    // Journal visible dans l'admin : permet de voir ce qu'iKeePay envoie vraiment (corps masqué, 100 derniers appels).
    const journal = async (result, httpStatus, orderId = null) => {
      try {
        await sqlRun(
          "INSERT INTO payment_webhook_log (id, received_at, provider, result, http_status, order_id, body) VALUES (?, ?, ?, ?, ?, ?, ?)",
          [`wh_${randomBytes(8).toString("hex")}`, nowIso(), provider.name, result, httpStatus, orderId, redactWebhookPayload(rawBody).slice(0, 2000)],
        );
        await sqlRun("DELETE FROM payment_webhook_log WHERE id NOT IN (SELECT id FROM payment_webhook_log ORDER BY received_at DESC LIMIT 100)");
      } catch { /* le journal ne doit jamais bloquer un paiement */ }
    };
    if (["ikeepay", "ikeepay_inline"].includes(provider.name)) {
      deps.log?.("payments-ikeepay-webhook", `body=${redactWebhookPayload(rawBody)}`);
    }
    const verified = await provider.verifyWebhook({ headers: req.headers, rawBody, query: url?.searchParams });
    if (!verified.ok) {
      const status = ["invalid_signature", "invalid_token"].includes(verified.error) ? 401 : 400;
      await journal(verified.error || "invalid_webhook", status);
      return sendJson(res, status, { ok: false, error: verified.error || "invalid_webhook" });
    }
    const order = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [verified.orderId]);
    if (!order) { await journal("order_not_found", 404, verified.orderId); return sendJson(res, 404, { ok: false, error: "order_not_found" }); }
    if (!verified.paid) { await journal("ignored_not_paid", 200, order.id); return sendJson(res, 200, { ok: true, ignored: true }); }

    const inlineUsdOrder = order.provider === "ikeepay_inline";
    const expectedAmount = inlineUsdOrder ? Number(order.payment_amount_usd) : Number(order.amount);
    const expectedCurrency = inlineUsdOrder ? String(order.payment_currency || "").toUpperCase() : String(order.currency || "").toUpperCase();
    const receivedCents = verified.amount === null ? NaN : Math.round(verified.amount * 100);
    const amountMismatch = !verified.amountProvided || verified.amount === null || !Number.isFinite(expectedAmount)
      || (inlineUsdOrder && Math.abs(verified.amount * 100 - receivedCents) > 1e-7)
      || (verified.amount !== null && receivedCents !== Math.round(expectedAmount * 100));
    const currencyMismatch = inlineUsdOrder
      ? (!expectedAmount || expectedCurrency !== "USD" || String(verified.currency || "").toUpperCase() !== "USD")
      : Boolean(verified.currency && verified.currency !== expectedCurrency);
    const productMismatch = Boolean(verified.product && verified.product !== order.product);
    if (amountMismatch || currencyMismatch || productMismatch) {
      // Montant différent de la commande : on ne livre rien automatiquement.
      await sqlRun("UPDATE payment_orders SET status = 'review', updated_at = ? WHERE id = ? AND status = 'pending'", [nowIso(), order.id]);
      deps.log?.("payments-webhook", JSON.stringify({ event: "payment_review", ref: order.id, provider: order.provider, expectedAmount: Number.isFinite(expectedAmount) ? expectedAmount : null, expectedCurrency, receivedAmount: verified.amount, receivedCurrency: verified.currency, amountMismatch, currencyMismatch, productMismatch }));
      await journal(`review_${[amountMismatch && "montant", currencyMismatch && "devise", productMismatch && "produit"].filter(Boolean).join("_")}`, 200, order.id);
      return sendJson(res, 200, { ok: true, review: true });
    }
    try {
      const result = await markPaidAndFulfil(order.id, verified.providerRef || null);
      await journal(result.ok ? "paid" : `echec_${result.error || "livraison"}`, result.ok ? 200 : result.status || 409, order.id);
      return sendJson(res, result.ok ? 200 : result.status || 409, result.ok ? { ok: true } : { ok: false, error: result.error });
    } catch {
      // 500 : le service de paiement réessaiera, la livraison est idempotente.
      await journal("fulfilment_failed", 500, order.id);
      return sendJson(res, 500, { ok: false, error: "fulfilment_failed" });
    }
  }

  async function handleMyOrders(req, res) {
    const session = await deps.currentSession(req);
    if (!session?.user) return sendJson(res, 401, { ok: false, error: "login_required" });
    const orders = await sqlAll("SELECT * FROM payment_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 20", [session.user.id]);
    const licences = await sqlAll(
      "SELECT * FROM mt5_licenses WHERE user_id = ? ORDER BY created_at DESC LIMIT 20",
      [session.user.id],
    );
    return sendJson(res, 200, { ok: true, orders: orders.map(publicOrder), licences: licences.map(publicLicence) });
  }

  async function handlePaymentStatus(req, res, url) {
    const session = await deps.currentSession(req);
    if (!session?.user) return sendJson(res, 401, { ok: false, error: "login_required" });
    const ref = String(url.searchParams.get("ref") || "").trim();
    if (!/^ord_[a-f0-9]{16}$/i.test(ref)) return sendJson(res, 400, { ok: false, error: "invalid_reference" });
    const order = await sqlGet("SELECT * FROM payment_orders WHERE id = ? AND user_id = ?", [ref, session.user.id]);
    if (!order) return sendJson(res, 404, { ok: false, error: "order_not_found" });
    let delivery = null;
    const orderMeta = parseMeta(order.meta);
    const orderKind = orderMeta.deliveryKind || (order.product === "smc_license" ? "mt5_license" : "premium_days");
    if (order.status === "paid" && order.fulfilled_at) {
      const licenceInfo = async () => {
        const licence = await sqlGet("SELECT status, expires_on, account_1, account_2 FROM mt5_licenses WHERE order_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 1", [order.id, session.user.id]);
        return licence ? { status: licence.status, expiresOn: licence.expires_on || null, accountsRequired: !licence.account_1 } : { status: "processing" };
      };
      const premiumInfo = async () => {
        const user = await sqlGet("SELECT plan, premium_until FROM users WHERE id = ?", [session.user.id]);
        return { active: user?.plan === "premium", expiresAt: user?.premium_until || null };
      };
      if (orderKind === PACK_KIND) {
        delivery = { kind: "pack", licence: await licenceInfo(), premium: await premiumInfo() };
      } else if (LICENCE_KINDS.has(orderKind)) {
        delivery = { kind: "smc_license", ...(await licenceInfo()) };
      } else {
        delivery = { kind: "premium", ...(await premiumInfo()) };
      }
    }
    let paymentUrl = null;
    if (["pending", "review"].includes(order.status) && order.checkout_url) {
      try {
        const parsed = new URL(order.checkout_url);
        if (parsed.origin === "https://ikeepay.com") paymentUrl = parsed.href;
      } catch { /* invalid stored links are not returned */ }
    }
    return sendJson(res, 200, {
      ok: true, ref: order.id, product: order.product, status: order.status, page: returnPageForKind(orderKind),
      total: Number(order.amount), currency: order.currency, originalAmountXof: order.original_amount_xof == null ? (String(order.currency).toUpperCase() === "XOF" ? Number(order.amount) : null) : Number(order.original_amount_xof),
      paymentAmountUsd: order.payment_amount_usd == null ? null : Number(order.payment_amount_usd), paymentCurrency: order.payment_currency || null,
      exchangeRate: order.exchange_rate == null ? null : Number(order.exchange_rate), exchangeRateSource: order.exchange_rate_source || null, exchangeRateTimestamp: order.exchange_rate_timestamp || null,
      payment_url: paymentUrl,
      claimedAt: parseMeta(order.meta).clientPaymentClaim?.reportedAt || null,
      delivery,
    });
  }

  async function handlePaymentClaim(req, res) {
    const session = await deps.currentSession(req);
    if (!session?.user) return sendJson(res, 401, { ok: false, error: "login_required" });
    const rate = await rateLimitPaymentClaim(req, session.user.id);
    if (!rate?.ok) return sendJson(res, 429, { ok: false, error: "payment_claim_rate_limited", retryAfterSeconds: Number(rate?.retryAfterSeconds) || 600 });
    const body = await deps.readBody(req);
    const ref = String(body?.ref || "").trim();
    if (!/^ord_[a-f0-9]{16}$/i.test(ref)) return sendJson(res, 400, { ok: false, error: "invalid_reference" });
    const now = nowIso();
    const outcome = await deps.withTransaction(async (tx) => {
      const order = await tx.get("SELECT * FROM payment_orders WHERE id = ? AND user_id = ?", [ref, session.user.id]);
      if (!order) return { status: 404, error: "order_not_found" };
      if (order.provider !== "ikeepay_inline") return { status: 409, error: "claim_not_supported" };
      if (order.status === "paid") return { status: 200, alreadyPaid: true, orderStatus: "paid" };
      if (!["pending", "review"].includes(order.status)) return { status: 409, error: "order_not_claimable" };
      const meta = parseMeta(order.meta);
      if (meta.clientPaymentClaim?.reportedAt) return { status: 200, alreadyClaimed: true, orderStatus: order.status };
      meta.clientPaymentClaim = { reportedAt: now };
      const update = await tx.run(
        "UPDATE payment_orders SET status = CASE WHEN status = 'pending' THEN 'review' ELSE status END, meta = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status IN ('pending','review') AND meta = ?",
        [JSON.stringify(meta), now, ref, session.user.id, order.meta || "{}"],
      );
      if (!changed(update)) {
        const latest = await tx.get("SELECT status, meta FROM payment_orders WHERE id = ? AND user_id = ?", [ref, session.user.id]);
        const latestMeta = parseMeta(latest?.meta);
        if (latestMeta.clientPaymentClaim?.reportedAt) return { status: 200, alreadyClaimed: true, orderStatus: latest?.status };
        return { status: 409, error: "order_not_claimable" };
      }
      await tx.run("INSERT INTO admin_notifications (id,at,kind,target,detail) VALUES (?,?,?,?,?)", [
        newId("adn"), now, "payment_claimed", ref,
        JSON.stringify({ ref, amount: Number(order.amount), currency: order.currency, email: session.user.email || "" }).slice(0, 1000),
      ]);
      return { status: 200, alreadyClaimed: false, orderStatus: order.status === "pending" ? "review" : "review" };
    });
    if (outcome.status !== 200) return sendJson(res, outcome.status, { ok: false, error: outcome.error });
    return sendJson(res, 200, { ok: true, alreadyClaimed: Boolean(outcome.alreadyClaimed), alreadyPaid: Boolean(outcome.alreadyPaid), status: outcome.orderStatus });
  }

  // Le client renseigne lui-même ses comptes MT5 depuis son compte, après paiement.
  // La licence reste « draft » : l'admin prépare le fichier puis la passe en « delivered ».
  async function handleMyLicenceAccounts(req, res) {
    const session = await deps.currentSession(req);
    if (!session?.user) return sendJson(res, 401, { ok: false, error: "login_required" });
    const body = await deps.readBody(req);
    const id = String(body?.id || "");
    const licence = id ? await sqlGet("SELECT * FROM mt5_licenses WHERE id = ? AND user_id = ?", [id, session.user.id]) : null;
    if (!licence) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
    if (licence.status !== "draft") {
      return sendJson(res, 409, { ok: false, error: "licence_locked", message: "Cette licence est déjà préparée. Contacte le support pour la modifier." });
    }
    const checked = validateLicenceInput(
      {
        customerName: licence.customer_name,
        whatsapp: body?.whatsapp ?? licence.whatsapp,
        account1: body?.account1,
        account2: body?.account2,
        expiresOn: licence.expires_on || "",
        status: "draft",
      },
      {},
    );
    if (!checked.ok) return sendJson(res, 400, { ok: false, error: "invalid_licence", errors: checked.errors });
    if (!checked.value.account1) {
      return sendJson(res, 400, { ok: false, error: "invalid_licence", errors: { account1: "Indique au moins un numéro de compte MT5." } });
    }
    const v = checked.value;
    await sqlRun(
      "UPDATE mt5_licenses SET whatsapp = ?, account_1 = ?, account_2 = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'draft'",
      [v.whatsapp, v.account1, v.account2, nowIso(), licence.id, session.user.id],
    );
    return sendJson(res, 200, { ok: true });
  }

  async function handleAdminWebhooks(req, res) {
    if (!(await adminGuard(req, res))) return;
    const rows = await sqlAll("SELECT id, received_at, provider, result, http_status, order_id, body FROM payment_webhook_log ORDER BY received_at DESC LIMIT 30");
    return sendJson(res, 200, {
      ok: true,
      webhooks: rows.map((row) => ({
        id: row.id, receivedAt: row.received_at, provider: row.provider, result: row.result,
        httpStatus: row.http_status, orderId: row.order_id, body: row.body,
      })),
    });
  }

  async function handleAdminOrders(req, res, url) {
    if (!(await adminGuard(req, res))) return;
    const status = String(url.searchParams.get("status") || "").trim();
    const hasPagination = url.searchParams.has("limit") || url.searchParams.has("before");
    const limitRaw = url.searchParams.get("limit");
    const limit = limitRaw === null ? 200 : Number(limitRaw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) return sendJson(res, 400, { ok: false, error: "invalid_limit" });
    const beforeRaw = url.searchParams.get("before");
    const cursor = beforeRaw === null ? null : decodeOrderCursor(beforeRaw);
    if (beforeRaw !== null && !cursor) return sendJson(res, 400, { ok: false, error: "invalid_cursor" });
    const conditions = [];
    const params = [];
    if (["pending", "paid", "review", "failed", "cancelled"].includes(status)) { conditions.push("o.status = ?"); params.push(status); }
    if (cursor) { conditions.push("(o.created_at < ? OR (o.created_at = ? AND o.id < ?))"); params.push(cursor.createdAt, cursor.createdAt, cursor.id); }
    const rows = await sqlAll(
      `SELECT o.*, u.email AS user_email, u.name AS user_name FROM payment_orders o
       LEFT JOIN users u ON u.id = o.user_id ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""} ORDER BY o.created_at DESC, o.id DESC LIMIT ?`,
      [...params, limit + 1],
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const payload = {
      ok: true,
      orders: page.map((row) => ({ ...publicOrder(row), userEmail: row.user_email || null, userName: row.user_name || null, meta: parseMeta(row.meta) })),
    };
    if (hasPagination) payload.nextBefore = hasMore && page.length ? encodeOrderCursor(page.at(-1)) : null;
    return sendJson(res, 200, payload);
  }

  async function handleAdminOrderAction(req, res, action) {
    const admin = await adminGuard(req, res);
    if (!admin) return;
    const body = await deps.readBody(req);
    const orderId = String(body?.orderId || "");
    if (!orderId) return sendJson(res, 400, { ok: false, error: "order_required" });
    if (action === "mark-paid") {
      try {
        const before = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId]);
        if (!before) return sendJson(res, 404, { ok: false, error: "order_not_found" });
        if (!["pending", "review"].includes(before.status)) return sendJson(res, 409, { ok: false, error: "order_not_payable", orderStatus: before.status });
        const confirmedAt = nowIso();
        const confirmedBy = admin.user?.email || (admin.via === "token" ? "ADMIN_TOKEN (secours)" : "admin");
        const meta = { ...parseMeta(before.meta), manualConfirmation: { confirmedAt, confirmedBy } };
        const update = await sqlRun("UPDATE payment_orders SET status = 'paid', paid_at = ?, updated_at = ?, meta = ? WHERE id = ? AND status IN ('pending', 'review')", [confirmedAt, confirmedAt, JSON.stringify(meta), orderId]);
        if (!changed(update)) return sendJson(res, 409, { ok: false, error: "order_not_payable" });
        let order = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId]);
        await logAdminAction(req, admin, "order_marked_paid_manual", orderId, orderAuditSummary(before), orderAuditSummary(order));
        await recordPromoRedemption(order);
        const delivery = await fulfilOrder(order);
        order = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId]);
        return sendJson(res, 200, { ok: true, alreadyPaid: false, ...delivery, order: publicOrder(order) });
      } catch {
        return sendJson(res, 500, { ok: false, error: "fulfilment_failed", message: "Paiement noté mais livraison impossible. Réessaie." });
      }
    }
    const before = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId]);
    if (!before) return sendJson(res, 409, { ok: false, error: "order_not_cancellable" });
    const update = await sqlRun("UPDATE payment_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('pending', 'review')", [nowIso(), orderId]);
    if (!changed(update)) return sendJson(res, 409, { ok: false, error: "order_not_cancellable" });
    const after = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId]);
    await logAdminAction(req, admin, "order_cancelled", orderId, orderAuditSummary(before), orderAuditSummary(after));
    return sendJson(res, 200, { ok: true });
  }

  async function handleAdminFinanceSummary(req, res) {
    if (!(await adminGuard(req, res))) return;
    const since30d = new Date(Date.now() - 30 * 86400_000).toISOString();
    const since14d = new Date(Date.now() - 13 * 86400_000).toISOString().slice(0, 10);
    const totals = await sqlAll("SELECT currency, SUM(amount) AS revenue, COUNT(*) AS paid_count FROM payment_orders WHERE status = 'paid' AND paid_at >= ? GROUP BY currency", [since30d]);
    const daily = await sqlAll("SELECT SUBSTR(paid_at, 1, 10) AS day, currency, SUM(amount) AS revenue FROM payment_orders WHERE status = 'paid' AND paid_at >= ? GROUP BY SUBSTR(paid_at, 1, 10), currency", [since14d]);
    const byCurrency = Object.fromEntries(totals.map((row) => [String(row.currency || "XOF").toUpperCase(), Number(row.revenue) || 0]));
    const dailyXof = new Map(daily.filter((row) => String(row.currency || "XOF").toUpperCase() === "XOF").map((row) => [row.day, Number(row.revenue) || 0]));
    const series14d = Array.from({ length: 14 }, (_, index) => {
      const date = new Date(Date.now() - (13 - index) * 86400_000).toISOString().slice(0, 10);
      return { date, revenue: dailyXof.get(date) || 0 };
    });
    return sendJson(res, 200, { revenue30d: byCurrency.XOF || 0, paidCount: totals.reduce((sum, row) => sum + (Number(row.paid_count) || 0), 0), series14d, byCurrency });
  }

  async function findUserIdByEmail(email) {
    const clean = String(email || "").trim().toLowerCase();
    if (!clean) return null;
    const user = await sqlGet("SELECT id FROM users WHERE email = ?", [clean]);
    return user?.id || null;
  }

  async function handleAdminLicences(req, res, url, action) {
    const admin = await adminGuard(req, res);
    if (!admin) return;

    if (action === "list") {
      const rows = await sqlAll(
        `SELECT l.*, u.email AS user_email FROM mt5_licenses l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.created_at DESC LIMIT 500`,
      );
      return sendJson(res, 200, { ok: true, licences: rows.map(publicLicence) });
    }

    if (action === "config") {
      const id = String(url.searchParams.get("id") || "");
      const licence = id ? await sqlGet("SELECT * FROM mt5_licenses WHERE id = ?", [id]) : null;
      if (!licence) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
      if (licence.status === "disabled") return sendJson(res, 409, { ok: false, error: "licence_disabled" });
      let content;
      try {
        content = buildLicenceConfig(licence);
      } catch (error) {
        return sendJson(res, 409, { ok: false, error: error.message, message: "Renseigne le compte MT5 et la date d'expiration avant de générer le fichier." });
      }
      await logAdminAction(req, admin, "mt5_license_config_downloaded", id, null, licenceAuditSummary(licence));
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${licenceConfigFilename(licence)}"`,
        "Cache-Control": "no-store",
      });
      res.end(content);
      return;
    }

    const body = await deps.readBody(req);

    if (action === "delete") {
      const id = String(body?.id || "");
      if (!id || id.length > 128) return sendJson(res, 400, { ok: false, error: "invalid_licence_id" });
      const before = await sqlGet("SELECT * FROM mt5_licenses WHERE id = ?", [id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
      const result = await sqlRun("DELETE FROM mt5_licenses WHERE id = ?", [id]);
      if (!changed(result)) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
      await logAdminAction(req, admin, "mt5_license_deleted", id, licenceAuditSummary(before), null);
      return sendJson(res, 200, { ok: true });
    }

    const checked = validateLicenceInput(body);
    if (!checked.ok) return sendJson(res, 400, { ok: false, error: "invalid_licence", errors: checked.errors });
    const v = checked.value;
    const stamp = nowIso();

    if (action === "create") {
      const userId = await findUserIdByEmail(body.userEmail);
      const id = newId("lic");
      await sqlRun(
        `INSERT INTO mt5_licenses (id, order_id, user_id, customer_name, whatsapp, account_1, account_2, expires_on, status, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, userId, v.customerName, v.whatsapp, v.account1, v.account2, v.expiresOn, v.status, stamp, stamp],
      );
      const created = await sqlGet("SELECT * FROM mt5_licenses WHERE id = ?", [id]);
      await logAdminAction(req, admin, "mt5_license_created", id, null, licenceAuditSummary(created));
      return sendJson(res, 200, { ok: true, id });
    }

    // update
    const id = String(body?.id || "");
    if (!id || id.length > 128) return sendJson(res, 400, { ok: false, error: "invalid_licence_id" });
    const before = await sqlGet("SELECT * FROM mt5_licenses WHERE id = ?", [id]);
    if (!before) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
    const result = await sqlRun(
      `UPDATE mt5_licenses SET customer_name = ?, whatsapp = ?, account_1 = ?, account_2 = ?, expires_on = ?, status = ?, updated_at = ? WHERE id = ?`,
      [v.customerName, v.whatsapp, v.account1, v.account2, v.expiresOn, v.status, stamp, id],
    );
    if (!changed(result)) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
    const after = await sqlGet("SELECT * FROM mt5_licenses WHERE id = ?", [id]);
    await logAdminAction(req, admin, "mt5_license_updated", id, licenceAuditSummary(before), licenceAuditSummary(after));
    return sendJson(res, 200, { ok: true });
  }

  // Renvoie true si la route a été traitée ici, false sinon.
  async function handlePublicCatalog(res) {
    const products = await getCatalogProducts();
    const result = [];
    const now = nowIso();
    const campaign = await sqlGet("SELECT promo_id FROM campaigns WHERE enabled = 1 AND promo_id IS NOT NULL AND starts_at <= ? AND ends_at > ? ORDER BY starts_at DESC LIMIT 1", [now, now]);
    const linkedPromo = campaign?.promo_id ? (await getCatalogPromos()).find((promo) => promo.id === campaign.promo_id) : null;
    for (const product of products) {
      const automatic = linkedPromo?.mode === "auto" ? await applyPromotion(product, linkedPromo) : null;
      const item = { id: product.id, label: product.label, amount: product.amount, currency: product.currency };
      if (automatic && automatic.finalAmount < product.amount) item.discountedAmount = automatic.finalAmount;
      if (product.compareAt && product.compareAt > product.amount) item.compareAt = product.compareAt;
      result.push(item);
    }
    return sendJson(res, 200, { products: result });
  }

  async function handlePublicUsdXofRate(res) {
    try {
      const rate = await usdXofRateService.getCurrentExchangeRate();
      return sendJson(res, 200, {
        ok: true,
        xofPerUsd: rate.xofPerUsd,
        usdPerXof: rate.usdPerXof,
        source: rate.source,
        publishedAt: rate.publishedAt,
        fetchedAt: rate.fetchedAt,
      });
    } catch {
      return sendJson(res, 503, { ok: false, error: "exchange_rate_unavailable" });
    }
  }

  async function handleActiveCampaign(req, res) {
    const rate = typeof deps.consumeCampaignAttempt === "function" ? await deps.consumeCampaignAttempt(req) : { ok: true };
    if (!rate?.ok) return sendJson(res, 429, { ok: false, error: "campaign_rate_limited", retryAfterSeconds: rate.retryAfterSeconds });
    const now = nowIso();
    const row = await sqlGet("SELECT theme,pill,title,highlight,text,cta_label,cta_href,badge,ends_at,show_cards FROM campaigns WHERE enabled = 1 AND starts_at <= ? AND ends_at > ? ORDER BY starts_at DESC, created_at DESC LIMIT 1", [now, now]);
    if (!row) {
      if (typeof res.setHeader === "function") res.setHeader("Cache-Control", "public, max-age=60");
      return sendJson(res, 200, { campaign: null });
    }
    if (typeof res.setHeader === "function") res.setHeader("Cache-Control", "public, max-age=60");
    return sendJson(res, 200, { campaign: {
      theme: row.theme, pill: row.pill, title: row.title, highlight: row.highlight, text: row.text,
      ctaLabel: row.cta_label, ctaHref: row.cta_href, badge: row.badge, endsAt: row.ends_at,
      showCards: Boolean(Number(row.show_cards)),
    } });
  }

  async function handlePromoCheck(req, res) {
    const rate = await rateLimitPromoCheck(req);
    if (!rate?.ok) return sendJson(res, 429, { ok: false, error: "promo_rate_limited", retryAfterSeconds: rate.retryAfterSeconds });
    const body = await deps.readBody(req);
    const code = String(body?.code || "").trim().toUpperCase();
    const productId = String(body?.product || "").trim();
    if (!/^[A-Z0-9_-]{2,32}$/.test(code) || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(productId)) return sendJson(res, 400, { ok: false, error: "invalid_request" });
    const product = (await getCatalogProducts()).find((item) => item.id === productId);
    const promo = (await getCatalogPromos()).find((item) => item.mode === "code" && item.code === code);
    const applied = product && promo ? await applyPromotion(product, promo) : null;
    if (!applied) return sendJson(res, 200, { ok: true, valid: false, message: "Code invalide ou indisponible." });
    return sendJson(res, 200, { ok: true, valid: true, productId, baseAmount: product.amount, compareAt: product.compareAt || null, discount: applied.discount, amount: applied.finalAmount, currency: product.currency, banner: promo.banner || "" });
  }

  async function handleAdminCatalog(req, res, method, path) {
    const admin = await adminGuard(req, res);
    if (!admin) return;
    if (path === "/api/admin/v2/catalog" && method === "GET") {
      const [products, promos] = await Promise.all([getCatalogProducts({ includeInactive: true }), getCatalogPromos()]);
      return sendJson(res, 200, { products, promos });
    }
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
    const body = await deps.readBody(req); const stamp = nowIso();
    if (path === "/api/admin/v2/catalog/product") {
      const label = typeof body?.label === "string" ? body.label.trim().slice(0, 120) : "";
      const description = typeof body?.description === "string" ? body.description.trim().slice(0, 500) : "";
      const kind = String(body?.kind || ""); const amount = Number(body?.amount); const currency = String(body?.currency || "").trim().toUpperCase();
      if (label.length < 2 || !["premium_days","mt5_license",PACK_KIND,"manual"].includes(kind) || !Number.isFinite(amount) || amount < 1 || amount > 1e9 || !/^[A-Z]{3}$/.test(currency) || typeof body?.active !== "boolean") return sendJson(res, 400, { ok: false, error: "invalid_product" });
      const grantsPremium = kind === "premium_days" || kind === PACK_KIND;
      const days = grantsPremium ? Number(body?.days) : 0;
      if (grantsPremium && (!Number.isInteger(days) || days < 1 || days > 3650)) return sendJson(res, 400, { ok: false, error: "invalid_product_days" });
      // Prix barré (ancien prix) : facultatif, mais forcément supérieur au prix de vente.
      const rawCompare = body?.compareAt;
      const compareAt = rawCompare === null || rawCompare === undefined || rawCompare === "" || Number(rawCompare) === 0 ? null : Number(rawCompare);
      if (compareAt !== null && (!Number.isFinite(compareAt) || compareAt <= amount || compareAt > 1e9)) return sendJson(res, 400, { ok: false, error: "invalid_compare_at", message: "Le prix barré doit être supérieur au prix de vente." });
      const suppliedId = body?.id != null && body.id !== "";
      const slug = label.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70);
      const id = suppliedId ? String(body.id) : slug;
      if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id)) return sendJson(res, 400, { ok: false, error: "invalid_product_id" });
      const beforeRow = await sqlGet("SELECT * FROM catalog_products WHERE id = ?", [id]);
      if (suppliedId && !beforeRow) return sendJson(res, 404, { ok: false, error: "product_not_found" });
      if (!suppliedId && beforeRow) return sendJson(res, 409, { ok: false, error: "product_id_exists" });
      const before = beforeRow ? catalogProduct(beforeRow) : null;
      const sort = Number(beforeRow?.sort ?? (await sqlGet("SELECT COALESCE(MAX(sort),-1)+1 AS n FROM catalog_products"))?.n) || 0;
      await sqlRun(`INSERT INTO catalog_products (id,label,description,kind,days,amount,currency,compare_at,active,sort,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET label=excluded.label,description=excluded.description,kind=excluded.kind,days=excluded.days,amount=excluded.amount,currency=excluded.currency,compare_at=excluded.compare_at,active=excluded.active,updated_at=excluded.updated_at`,
      [id,label,description,kind,days,amount,currency,compareAt,body.active?1:0,sort,beforeRow?.created_at||stamp,stamp]);
      productCache = null; productCacheUntil = 0;
      const saved = catalogProduct(await sqlGet("SELECT * FROM catalog_products WHERE id = ?", [id]));
      await deps.logAdminAction?.(req, admin, "catalog_product_saved", id, { before, after: saved });
      return sendJson(res, 200, { ok: true, product: saved });
    }
    if (path === "/api/admin/v2/catalog/promo") {
      const suppliedId = body?.id != null && body.id !== ""; const id = suppliedId ? String(body.id) : newId("prm");
      const mode = String(body?.mode||""); const type = String(body?.type||"");
      const codeText = typeof body?.code === "string" ? body.code.trim().toUpperCase() : ""; const code = mode === "auto" ? null : codeText;
      const value = Number(body?.value); const maxUses = Number(body?.maxUses); const products = body?.products; const active = body?.active;
      const banner = typeof body?.banner === "string" ? body.banner.trim().slice(0,200) : "";
      if (!/^prm_[a-f0-9]{16}$/.test(id) || !["code","auto"].includes(mode) || (mode === "code" && !/^[A-Z0-9_-]{2,32}$/.test(codeText)) || (mode === "auto" && codeText) || !["percent","fixed"].includes(type) || !Number.isFinite(value) || value <= 0 || (type === "percent" && value >= 100) || value > 1e9 || !Array.isArray(products) || products.length > 100 || products.some((x)=>typeof x!=="string") || new Set(products).size!==products.length || !Number.isInteger(maxUses) || maxUses<0 || maxUses>1e7 || typeof active!=="boolean") return sendJson(res,400,{ok:false,error:"invalid_promo"});
      const date = (v) => v == null || v === "" ? null : typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined;
      const startsAt=date(body?.startsAt), endsAt=date(body?.endsAt);
      if (startsAt===undefined || endsAt===undefined || (startsAt&&endsAt&&endsAt<=startsAt)) return sendJson(res,400,{ok:false,error:"invalid_promo_period"});
      const allProducts=await getCatalogProducts({includeInactive:true});
      if (products.some((x)=>!allProducts.some((p)=>p.id===x))) return sendJson(res,400,{ok:false,error:"invalid_promo_products"});
      if (type === "fixed") { const targets=products.length?allProducts.filter((p)=>products.includes(p.id)):allProducts; if (!targets.length || new Set(targets.map((p)=>p.currency)).size!==1 || targets.some((p)=>value>=p.amount)) return sendJson(res,400,{ok:false,error:"invalid_fixed_discount"}); }
      const beforeRow=await sqlGet("SELECT * FROM promos WHERE id = ?",[id]);
      if (suppliedId&&!beforeRow) return sendJson(res,404,{ok:false,error:"promo_not_found"});
      if (code&&await sqlGet("SELECT id FROM promos WHERE code = ? AND id <> ?",[code,id])) return sendJson(res,409,{ok:false,error:"promo_code_exists"});
      const used=Number(beforeRow?.used)||0;
      await sqlRun(`INSERT INTO promos (id,code,mode,type,value,products,starts_at,ends_at,max_uses,used,banner,active,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT (id) DO UPDATE SET code=excluded.code,mode=excluded.mode,type=excluded.type,value=excluded.value,products=excluded.products,starts_at=excluded.starts_at,ends_at=excluded.ends_at,max_uses=excluded.max_uses,banner=excluded.banner,active=excluded.active,updated_at=excluded.updated_at`,
      [id,code,mode,type,value,JSON.stringify(products),startsAt,endsAt,maxUses,used,banner,active?1:0,beforeRow?.created_at||stamp,stamp]);
      const saved=catalogPromo(await sqlGet("SELECT * FROM promos WHERE id = ?",[id]));
      await deps.logAdminAction?.(req,admin,"catalog_promo_saved",id,{before:beforeRow?catalogPromo(beforeRow):null,after:saved});
      return sendJson(res,200,{ok:true,promo:saved});
    }
    return sendJson(res,404,{ok:false,error:"not_found"});
  }

  const CAMPAIGN_THEMES = new Set(["noel", "nouvel-an", "saint-valentin", "aid", "paques", "independance", "black-friday", "perso"]);
  const CAMPAIGN_FIELDS = [
    ["name", 60], ["pill", 40], ["title", 60], ["highlight", 80], ["text", 160], ["ctaLabel", 30], ["badge", 40],
  ];
  function validateCampaignInput(body, { requireDates = false } = {}) {
    const value = {};
    const errors = {};
    for (const [key, max] of CAMPAIGN_FIELDS) {
      const text = typeof body?.[key] === "string" ? body[key].trim() : "";
      if (text.length > max || /[<>]/.test(text)) errors[key] = "invalid_text";
      value[key] = text;
    }
    value.theme = String(body?.theme || "");
    if (!CAMPAIGN_THEMES.has(value.theme)) errors.theme = "invalid_theme";
    value.ctaHref = String(body?.ctaHref || "").trim();
    const href = value.ctaHref;
    if (!(href.startsWith("/") && !href.startsWith("//") || href.startsWith("#") || /^https:\/\//i.test(href))) errors.ctaHref = "invalid_link";
    else if (/^https:\/\//i.test(href)) { try { if (new URL(href).protocol !== "https:") errors.ctaHref = "invalid_link"; } catch { errors.ctaHref = "invalid_link"; } }
    const dateValue = (input, key) => {
      if (input == null || input === "") { value[key] = null; return null; }
      const parsed = new Date(input);
      if (!Number.isFinite(parsed.getTime())) { errors[key] = "invalid_date"; return null; }
      value[key] = parsed.toISOString();
      return parsed.getTime();
    };
    const startMs = dateValue(body?.startsAt, "startsAt");
    const endMs = dateValue(body?.endsAt, "endsAt");
    if (requireDates && (startMs === null || endMs === null)) errors.dates = "required";
    if (startMs !== null && endMs !== null && endMs <= startMs) errors.endsAt = "must_follow_start";
    value.promoId = String(body?.promoId || "").trim() || null;
    value.enabled = body?.enabled === true || body?.enabled === "1" || body?.enabled === 1;
    value.showCards = body?.showCards !== false && body?.showCards !== "0" && body?.showCards !== 0;
    const announcesDiscount = CAMPAIGN_FIELDS.filter(([key]) => ["highlight", "text", "badge"].includes(key))
      .some(([key]) => /\d+(?:[.,]\d+)?\s*%/.test(value[key]));
    if (announcesDiscount && !value.promoId) errors.promoId = "discount_requires_promo";
    return { ok: Object.keys(errors).length === 0, value, errors, announcesDiscount };
  }

  async function campaignPromoIsValid(promoId, announcesDiscount) {
    if (!promoId) return !announcesDiscount;
    const row = await sqlGet("SELECT * FROM promos WHERE id = ?", [promoId]);
    if (!row) return false;
    const promo = catalogPromo(row);
    return promo.active && (!announcesDiscount || (promo.mode === "auto" && promoIsAvailable(promo, "smc_license")));
  }

  async function handleAdminCampaigns(req, res, method, path) {
    const admin = await adminGuard(req, res);
    if (!admin) return;
    if (path === "/api/admin/v2/campaigns" && method === "GET") {
      const [rows, promoRows] = await Promise.all([
        sqlAll("SELECT * FROM campaigns ORDER BY created_at DESC,id"),
        sqlAll("SELECT id,code FROM promos WHERE active = 1 ORDER BY created_at,id"),
      ]);
      return sendJson(res, 200, {
        campaigns: rows.map((row) => ({ id: row.id, name: row.name, theme: row.theme, pill: row.pill, title: row.title, highlight: row.highlight, text: row.text, ctaLabel: row.cta_label, ctaHref: row.cta_href, badge: row.badge, startsAt: row.starts_at, endsAt: row.ends_at, promoId: row.promo_id, enabled: Boolean(Number(row.enabled)), showCards: Boolean(Number(row.show_cards)) })),
        promos: promoRows.map((row) => ({ id: row.id, code: row.code || "" })),
      });
    }
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
    const body = await deps.readBody(req);
    if (path.endsWith("/campaigns/save")) {
      const checked = validateCampaignInput(body, { requireDates: body?.enabled === true || body?.enabled === "1" });
      if (!checked.ok) return sendJson(res, 400, { ok: false, error: "invalid_campaign", errors: checked.errors, message: checked.errors.promoId ? "Une réduction annoncée doit être liée à une promotion du catalogue" : undefined });
      if (!(await campaignPromoIsValid(checked.value.promoId, checked.announcesDiscount))) return sendJson(res, 400, { ok: false, error: "invalid_campaign_promo", message: "Une réduction annoncée doit être liée à une promotion du catalogue" });
      const v = checked.value;
      const id = String(body?.id || "").trim() || newId("cmp");
      if (id.length > 100) return sendJson(res, 400, { ok: false, error: "invalid_campaign_id" });
      const before = body?.id ? await sqlGet("SELECT * FROM campaigns WHERE id = ?", [id]) : null;
      const stamp = nowIso();
      if (before) {
        await sqlRun("UPDATE campaigns SET name=?,theme=?,pill=?,title=?,highlight=?,text=?,cta_label=?,cta_href=?,badge=?,starts_at=?,ends_at=?,promo_id=?,enabled=?,show_cards=?,updated_at=? WHERE id=?", [v.name,v.theme,v.pill,v.title,v.highlight,v.text,v.ctaLabel,v.ctaHref,v.badge,v.startsAt,v.endsAt,v.promoId,v.enabled?1:0,v.showCards?1:0,stamp,id]);
      } else {
        await sqlRun("INSERT INTO campaigns (id,name,theme,pill,title,highlight,text,cta_label,cta_href,badge,starts_at,ends_at,promo_id,enabled,show_cards,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", [id,v.name,v.theme,v.pill,v.title,v.highlight,v.text,v.ctaLabel,v.ctaHref,v.badge,v.startsAt,v.endsAt,v.promoId,v.enabled?1:0,v.showCards?1:0,stamp,stamp]);
      }
      const after = await sqlGet("SELECT * FROM campaigns WHERE id=?", [id]);
      await deps.logAdminAction?.(req, admin, "campaign_saved", id, { before, after });
      return sendJson(res, 200, { ok: true, id });
    }
    if (path.endsWith("/campaigns/toggle")) {
      const id = String(body?.id || "").trim();
      if (!id || typeof body?.enabled !== "boolean") return sendJson(res, 400, { ok: false, error: "invalid_campaign_toggle" });
      const before = await sqlGet("SELECT * FROM campaigns WHERE id=?", [id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "campaign_not_found" });
      if (body.enabled) {
        const checked = validateCampaignInput({ ...before, ctaLabel: before.cta_label, ctaHref: before.cta_href, promoId: before.promo_id, startsAt: before.starts_at, endsAt: before.ends_at, showCards: before.show_cards, enabled: true }, { requireDates: true });
        if (!checked.ok) return sendJson(res, 400, { ok: false, error: "invalid_campaign", errors: checked.errors });
        if (!(await campaignPromoIsValid(checked.value.promoId, checked.announcesDiscount))) return sendJson(res, 400, { ok: false, error: "invalid_campaign_promo", message: "Une réduction annoncée doit être liée à une promotion du catalogue" });
      }
      await sqlRun("UPDATE campaigns SET enabled=?,updated_at=? WHERE id=?", [body.enabled ? 1 : 0, nowIso(), id]);
      const after = await sqlGet("SELECT * FROM campaigns WHERE id=?", [id]);
      await deps.logAdminAction?.(req, admin, "campaign_toggled", id, { before, after });
      return sendJson(res, 200, { ok: true });
    }
    if (path.endsWith("/campaigns/delete")) {
      const id = String(body?.id || "").trim();
      if (!id || id.length > 100) return sendJson(res, 400, { ok: false, error: "invalid_campaign_id" });
      const before = await sqlGet("SELECT * FROM campaigns WHERE id=?", [id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "campaign_not_found" });
      await sqlRun("DELETE FROM campaigns WHERE id=?", [id]);
      await deps.logAdminAction?.(req, admin, "campaign_deleted", id, { before, after: null });
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 404, { ok: false, error: "not_found" });
  }

  return async function handlePaymentRoute(req, res, url) {
    const path = url.pathname;
    const isPayments = path.startsWith("/api/payments/");
    const isCurrencyRate = path === "/api/currency/usd-xof";
    const isPublicCatalog = path === "/api/catalog";
    const isActiveCampaign = path === "/api/campaigns/active";
    const isPromoCheck = path === "/api/promo/check";
    const isAdminCatalog = path === "/api/admin/v2/catalog" || path.startsWith("/api/admin/v2/catalog/");
    const isAdminCampaigns = path === "/api/admin/v2/campaigns" || path.startsWith("/api/admin/v2/campaigns/");
    const isAdminFinanceSummary = path === "/api/admin/v2/finance/summary";
    const isAdminOrders = path === "/api/admin/orders" || path.startsWith("/api/admin/orders/");
    const isAdminLicences = path === "/api/admin/mt5-licenses" || path.startsWith("/api/admin/mt5-licenses/");
    if (!isPayments && !isCurrencyRate && !isPublicCatalog && !isActiveCampaign && !isPromoCheck && !isAdminCampaigns && !isAdminCatalog && !isAdminOrders && !isAdminLicences && !isAdminFinanceSummary) return false;

    await deps.ensureTables();
    await ensureCatalogSeed();
    const method = req.method;
    const notAllowed = () => sendJson(res, 405, { ok: false, error: "method_not_allowed" });

    if (isPublicCatalog) {
      if (method !== "GET") return notAllowed(), true;
      await handlePublicCatalog(res);
      return true;
    }
    if (isCurrencyRate) {
      if (method !== "GET") return notAllowed(), true;
      await handlePublicUsdXofRate(res);
      return true;
    }
    if (isActiveCampaign) {
      if (method !== "GET") return notAllowed(), true;
      await handleActiveCampaign(req, res);
      return true;
    }
    if (isPromoCheck) {
      if (method !== "POST") return notAllowed(), true;
      await handlePromoCheck(req, res);
      return true;
    }
    if (isAdminCatalog) {
      await handleAdminCatalog(req, res, method, path);
      return true;
    }
    if (isAdminCampaigns) {
      await handleAdminCampaigns(req, res, method, path);
      return true;
    }

    if (path === "/api/payments/config") {
      if (method !== "GET") return notAllowed(), true;
      const provider = getProvider();
      sendJson(res, 200, {
        ok: true,
        provider: provider.name,
        mode: provider.mode,
        configured: provider.isConfigured(),
        supportUrl: resolveSupportUrl(deps.env),
        products: (await getCatalogProducts()).map(({ id, label, amount, currency, active }) => ({ id, label, amount, currency, active })),
      });
      return true;
    }
    if (path === "/api/payments/checkout") {
      if (method !== "POST") return notAllowed(), true;
      await handleCheckout(req, res);
      return true;
    }
    if (path === "/api/payments/status") {
      if (method !== "GET") return notAllowed(), true;
      await handlePaymentStatus(req, res, url);
      return true;
    }
    if (path === "/api/payments/claim") {
      if (method !== "POST") return notAllowed(), true;
      await handlePaymentClaim(req, res);
      return true;
    }
    if (path === "/api/payments/webhook") {
      if (method !== "POST") return notAllowed(), true;
      await handleWebhook(req, res, url);
      return true;
    }
    if (path === "/api/payments/my-orders") {
      if (method !== "GET") return notAllowed(), true;
      await handleMyOrders(req, res);
      return true;
    }
    if (path === "/api/payments/my-licence/accounts") {
      if (method !== "POST") return notAllowed(), true;
      await handleMyLicenceAccounts(req, res);
      return true;
    }
    if (path === "/api/admin/orders/webhooks") {
      if (method !== "GET") return notAllowed(), true;
      await handleAdminWebhooks(req, res);
      return true;
    }
    if (path === "/api/admin/orders") {
      if (method !== "GET") return notAllowed(), true;
      await handleAdminOrders(req, res, url);
      return true;
    }
    if (path === "/api/admin/v2/finance/summary") {
      if (method !== "GET") return notAllowed(), true;
      await handleAdminFinanceSummary(req, res);
      return true;
    }
    if (path === "/api/admin/orders/mark-paid" || path === "/api/admin/orders/cancel") {
      if (method !== "POST") return notAllowed(), true;
      await handleAdminOrderAction(req, res, path.endsWith("mark-paid") ? "mark-paid" : "cancel");
      return true;
    }
    if (path === "/api/admin/mt5-licenses") {
      if (method === "GET") await handleAdminLicences(req, res, url, "list");
      else if (method === "POST") await handleAdminLicences(req, res, url, "create");
      else notAllowed();
      return true;
    }
    if (path === "/api/admin/mt5-licenses/update" || path === "/api/admin/mt5-licenses/delete") {
      if (method !== "POST") return notAllowed(), true;
      await handleAdminLicences(req, res, url, path.endsWith("update") ? "update" : "delete");
      return true;
    }
    if (path === "/api/admin/mt5-licenses/config") {
      if (method !== "GET") return notAllowed(), true;
      await handleAdminLicences(req, res, url, "config");
      return true;
    }
    sendJson(res, 404, { ok: false, error: "not_found" });
    return true;
  };
}
