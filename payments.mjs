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
import { resolvePaymentProvider } from "./payment-providers.mjs";
import { validateLicenceInput, buildLicenceConfig, licenceConfigFilename } from "./licences.mjs";

const PRODUCT_DEFINITIONS = {
  premium_monthly: {
    id: "premium_monthly",
    kind: "premium",
    label: "Oracle Forex Premium (30 jours)",
    amount: 9.99,
    currency: "EUR",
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
    meta text NOT NULL DEFAULT '{}',
    created_at text NOT NULL,
    updated_at text NOT NULL,
    paid_at text,
    fulfilled_at text
  )`,
  `CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON payment_orders(user_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_payment_orders_status ON payment_orders(status, created_at)`,
  `CREATE TABLE IF NOT EXISTS payment_webhook_events (
    provider text NOT NULL,
    provider_ref text NOT NULL,
    order_id text NOT NULL,
    created_at text NOT NULL,
    PRIMARY KEY (provider, provider_ref)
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

function publicOrder(row) {
  return {
    id: row.id,
    product: row.product,
    amount: Number(row.amount),
    currency: row.currency,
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
  const getProducts = () => resolveProducts(deps.env);

  async function fulfilOrder(order) {
    // « Réservation » atomique : une commande n'est livrée qu'une seule fois même si
    // le webhook arrive deux fois ou si l'admin clique en même temps.
    const claim = await sqlRun(
      "UPDATE payment_orders SET fulfilled_at = ?, updated_at = ? WHERE id = ? AND status = 'paid' AND fulfilled_at IS NULL",
      [nowIso(), nowIso(), order.id],
    );
    if (!changed(claim)) return { fulfilled: false, reason: "already_fulfilled" };
    const product = getProducts()[order.product];
    try {
      if (product?.kind === "premium") {
        await deps.activatePremium(order.user_id, product.days, "payment");
      } else if (product?.kind === "smc_license") {
        const existing = await sqlGet("SELECT id FROM mt5_licenses WHERE order_id = ?", [order.id]);
        if (!existing) {
          const user = await sqlGet("SELECT name FROM users WHERE id = ?", [order.user_id]);
          const meta = parseMeta(order.meta);
          const stamp = nowIso();
          await sqlRun(
            `INSERT INTO mt5_licenses (id, order_id, user_id, customer_name, whatsapp, status, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`,
            [newId("lic"), order.id, order.user_id, user?.name || "Client", String(meta.whatsapp || ""), stamp, stamp],
          );
        }
      }
      return { fulfilled: true, product: order.product };
    } catch (error) {
      // On libère la réservation : le prochain webhook (ou l'admin) pourra réessayer.
      await sqlRun("UPDATE payment_orders SET fulfilled_at = NULL WHERE id = ?", [order.id]);
      deps.log?.("payments-fulfil", "livraison de commande échouée");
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
    const delivery = await fulfilOrder(order);
    return { ok: true, alreadyPaid: !changed(update), ...delivery, order: publicOrder(await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [orderId])) };
  }

  async function adminGuard(req, res, requiredRole = "support") {
    const admin = deps.requireAdminRole
      ? await deps.requireAdminRole(req, requiredRole)
      : await deps.requireAdmin(req);
    if (!admin.ok) {
      sendJson(res, admin.status, admin);
      return false;
    }
    return admin;
  }

  async function auditAdmin(admin, req, action, target, detail = {}) {
    if (!deps.logAdminAction) return;
    try {
      await deps.logAdminAction({ actor: admin.user?.email || "ADMIN_TOKEN (secours)", action, target, detail, ip: req.socket?.remoteAddress });
    } catch (error) {
      deps.log?.("admin-audit", "journalisation admin indisponible");
    }
  }

  async function handleCheckout(req, res) {
    const session = await deps.currentSession(req);
    if (!session?.user) return sendJson(res, 401, { ok: false, error: "login_required", message: "Connecte-toi pour continuer." });
    const body = await deps.readBody(req);
    const product = getProducts()[String(body?.product || "")];
    if (!product) return sendJson(res, 400, { ok: false, error: "unknown_product" });

    const provider = getProvider();
    if (!provider.isConfigured()) {
      return sendJson(res, 503, { ok: false, error: "payment_unavailable", message: "Le paiement en ligne n'est pas encore disponible." });
    }

    const meta = {};
    if (product.kind === "smc_license") {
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
    const existing = await sqlGet(
      "SELECT * FROM payment_orders WHERE user_id = ? AND product = ? AND status = 'pending' AND provider = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
      [session.user.id, product.id, provider.name, reuseSince],
    );
    if (existing && provider.mode === "redirect" && existing.checkout_url) {
      return sendJson(res, 200, { ok: true, orderId: existing.id, mode: "redirect", url: existing.checkout_url, reused: true });
    }

    const order = existing || {
      id: newId("ord"),
      user_id: session.user.id,
      product: product.id,
      amount: product.amount,
      currency: product.currency,
      provider: provider.name,
    };
    if (!existing) {
      const stamp = nowIso();
      await sqlRun(
        `INSERT INTO payment_orders (id, user_id, product, amount, currency, status, provider, meta, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        [order.id, order.user_id, order.product, order.amount, order.currency, order.provider, JSON.stringify(meta), stamp, stamp],
      );
    }

    const origin = deps.publicOrigin(req);
    try {
      const checkout = await provider.createCheckout({
        order,
        product,
        user: session.user,
        returnUrl: `${origin}${product.kind === "smc_license" ? "/indicateur-smc" : "/paiement"}?commande=${encodeURIComponent(order.id)}`,
        callbackUrl: `${origin}/api/payments/webhook`,
      });
      if (provider.mode === "redirect") {
        await sqlRun("UPDATE payment_orders SET checkout_url = ?, provider_ref = COALESCE(?, provider_ref), updated_at = ? WHERE id = ?", [checkout.url, checkout.providerRef || null, nowIso(), order.id]);
        return sendJson(res, 200, { ok: true, orderId: order.id, mode: "redirect", url: checkout.url });
      }
      return sendJson(res, 200, { ok: true, orderId: order.id, mode: "manual", instructions: checkout.instructions, contact: checkout.contact || null });
    } catch (error) {
      await sqlRun("UPDATE payment_orders SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'", [nowIso(), order.id]);
      deps.log?.("payments-checkout", "création de paiement échouée");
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
    let verified;
    try {
      verified = await provider.verifyWebhook({ headers: req.headers, rawBody, query: url?.searchParams });
    } catch {
      return sendJson(res, 400, { ok: false, error: "invalid_webhook" });
    }
    if (!verified.ok) {
      const status = ["invalid_signature", "invalid_token"].includes(verified.error) ? 401 : 400;
      return sendJson(res, status, { ok: false, error: verified.error || "invalid_webhook" });
    }
    const order = await sqlGet("SELECT * FROM payment_orders WHERE id = ?", [verified.orderId]);
    if (!order) return sendJson(res, 404, { ok: false, error: "order_not_found" });
    if (!verified.paid) return sendJson(res, 200, { ok: true, ignored: true });

    const expectedProduct = getProducts()[order.product];
    if (!expectedProduct || verified.amount === null || Math.abs(verified.amount - Number(order.amount)) > 0.01
      || !verified.currency || verified.currency !== String(order.currency).toUpperCase()
      || (verified.product && verified.product !== order.product)) {
      // Montant différent de la commande : on ne livre rien automatiquement.
      await sqlRun("UPDATE payment_orders SET status = 'review', updated_at = ? WHERE id = ? AND status = 'pending'", [nowIso(), order.id]);
      deps.log?.("payments-webhook", `montant inattendu pour la commande ${order.id}`);
      return sendJson(res, 200, { ok: true, review: true });
    }
    if (!verified.providerRef || verified.providerRef.length > 200) {
      return sendJson(res, 400, { ok: false, error: "invalid_webhook" });
    }
    const eventClaim = await sqlRun(
      "INSERT INTO payment_webhook_events (provider, provider_ref, order_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (provider, provider_ref) DO NOTHING",
      [provider.name, verified.providerRef, order.id, nowIso()],
    );
    if (!changed(eventClaim)) {
      const existingEvent = await sqlGet("SELECT order_id FROM payment_webhook_events WHERE provider = ? AND provider_ref = ?", [provider.name, verified.providerRef]);
      if (existingEvent?.order_id === order.id) return sendJson(res, 200, { ok: true, duplicate: true });
      return sendJson(res, 409, { ok: false, error: "duplicate_transaction" });
    }
    try {
      const result = await markPaidAndFulfil(order.id, verified.providerRef || null);
      return sendJson(res, result.ok ? 200 : result.status || 409, result.ok ? { ok: true } : { ok: false, error: result.error });
    } catch {
      await sqlRun("DELETE FROM payment_webhook_events WHERE provider = ? AND provider_ref = ? AND order_id = ?", [provider.name, verified.providerRef, order.id]);
      // 500 : le service de paiement réessaiera, la livraison est idempotente.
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

  async function handleAdminOrders(req, res, url) {
    if (!(await adminGuard(req, res, "lecture_seule"))) return;
    const status = String(url.searchParams.get("status") || "").trim();
    const where = ["pending", "paid", "review", "failed", "cancelled"].includes(status) ? "WHERE o.status = ?" : "";
    const rows = await sqlAll(
      `SELECT o.*, u.email AS user_email, u.name AS user_name FROM payment_orders o
       LEFT JOIN users u ON u.id = o.user_id ${where} ORDER BY o.created_at DESC LIMIT 200`,
      where ? [status] : [],
    );
    return sendJson(res, 200, {
      ok: true,
      orders: rows.map((row) => ({ ...publicOrder(row), userEmail: row.user_email || null, userName: row.user_name || null, meta: parseMeta(row.meta) })),
    });
  }

  async function handleAdminOrderAction(req, res, action) {
    const admin = await adminGuard(req, res);
    if (!admin) return;
    const body = await deps.readBody(req);
    const orderId = String(body?.orderId || "");
    if (!orderId) return sendJson(res, 400, { ok: false, error: "order_required" });
    if (action === "mark-paid") {
      try {
        const result = await markPaidAndFulfil(orderId);
        if (result.ok) await auditAdmin(admin, req, "payment_mark_paid", orderId, {});
        return sendJson(res, result.ok ? 200 : result.status || 409, result);
      } catch {
        return sendJson(res, 500, { ok: false, error: "fulfilment_failed", message: "Paiement noté mais livraison impossible. Réessaie." });
      }
    }
    const update = await sqlRun("UPDATE payment_orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('pending', 'review')", [nowIso(), orderId]);
    if (!changed(update)) return sendJson(res, 409, { ok: false, error: "order_not_cancellable" });
    await auditAdmin(admin, req, "payment_cancel", orderId, {});
    return sendJson(res, 200, { ok: true });
  }

  async function findUserIdByEmail(email) {
    const clean = String(email || "").trim().toLowerCase();
    if (!clean) return null;
    const user = await sqlGet("SELECT id FROM users WHERE email = ?", [clean]);
    return user?.id || null;
  }

  async function handleAdminLicences(req, res, url, action) {
    const admin = await adminGuard(req, res, action === "list" || action === "config" ? "lecture_seule" : "support");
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
      const result = await sqlRun("DELETE FROM mt5_licenses WHERE id = ?", [id]);
      if (!changed(result)) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
      await auditAdmin(admin, req, "mt5_license_delete", id, {});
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
      await auditAdmin(admin, req, "mt5_license_create", id, { status: v.status });
      return sendJson(res, 200, { ok: true, id });
    }

    // update
    const id = String(body?.id || "");
    const result = await sqlRun(
      `UPDATE mt5_licenses SET customer_name = ?, whatsapp = ?, account_1 = ?, account_2 = ?, expires_on = ?, status = ?, updated_at = ? WHERE id = ?`,
      [v.customerName, v.whatsapp, v.account1, v.account2, v.expiresOn, v.status, stamp, id],
    );
    if (!changed(result)) return sendJson(res, 404, { ok: false, error: "licence_not_found" });
    await auditAdmin(admin, req, v.status === "delivered" ? "mt5_license_deliver" : v.status === "disabled" ? "mt5_license_disable" : "mt5_license_update", id, { status: v.status });
    return sendJson(res, 200, { ok: true });
  }

  // Renvoie true si la route a été traitée ici, false sinon.
  return async function handlePaymentRoute(req, res, url) {
    const path = url.pathname;
    const isPayments = path.startsWith("/api/payments/");
    const isAdminOrders = path === "/api/admin/orders" || path.startsWith("/api/admin/orders/");
    const isAdminLicences = path === "/api/admin/mt5-licenses" || path.startsWith("/api/admin/mt5-licenses/");
    if (!isPayments && !isAdminOrders && !isAdminLicences) return false;

    await deps.ensureTables();
    const method = req.method;
    const notAllowed = () => sendJson(res, 405, { ok: false, error: "method_not_allowed" });

    if (path === "/api/payments/config") {
      if (method !== "GET") return notAllowed(), true;
      const provider = getProvider();
      sendJson(res, 200, {
        ok: true,
        provider: provider.name,
        mode: provider.mode,
        configured: provider.isConfigured(),
        products: Object.values(getProducts()).map(({ id, label, amount, currency }) => ({ id, label, amount, currency })),
      });
      return true;
    }
    if (path === "/api/payments/checkout") {
      if (method !== "POST") return notAllowed(), true;
      await handleCheckout(req, res);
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
    if (path === "/api/admin/orders") {
      if (method !== "GET") return notAllowed(), true;
      await handleAdminOrders(req, res, url);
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
