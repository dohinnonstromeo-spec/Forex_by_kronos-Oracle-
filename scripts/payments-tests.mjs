// Tests des commandes, du paiement et des licences MT5.
// Pas de serveur ni de réseau : le routeur de payments.mjs est appelé directement
// avec une base SQLite en mémoire et de faux req/res.
// Lancer : node --test scripts/payments-tests.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createPaymentRoutes, PAYMENT_SCHEMA_STATEMENTS, resolveProducts } from "../payments.mjs";
import { computeWebhookSignature, resolvePaymentProvider, verifyHmacSignature } from "../payment-providers.mjs";
import { buildLicenceConfig, isLicenceExpired, validateLicenceInput } from "../licences.mjs";
import { validateIkeepayCheckoutUrl, redactIkeepayCheckoutUrl, describeIkeepayMessage, inlineCheckoutMessage, checkoutFailureKind, classifyIframeLoad } from "../assets/ikeepay-inline.mjs";
import { convertXofToUsd, createUsdXofRateService, parseBceaoUsdXof } from "../currency.mjs";
import { formatDualCurrencyText, formatOrderCurrency } from "../assets/currency-display.mjs";

// ---------- licences ----------

test("licence : données valides acceptées, comptes normalisés", () => {
  const result = validateLicenceInput({
    customerName: "  Koffi M. ", whatsapp: "+229 01 97 96 10 67", account1: "00123456", account2: "", expiresOn: "2027-06-30", status: "delivered",
  });
  assert.equal(result.ok, true);
  assert.equal(result.value.customerName, "Koffi M.");
  assert.equal(result.value.account1, "123456");
  assert.equal(result.value.account2, null);
});

test("licence : refuse deux comptes identiques, date impossible, compte non numérique", () => {
  assert.equal(validateLicenceInput({ customerName: "Ama", account1: "111", account2: "111" }).errors.account2 !== undefined, true);
  assert.equal(validateLicenceInput({ customerName: "Ama", expiresOn: "2027-02-30" }).errors.expiresOn !== undefined, true);
  assert.equal(validateLicenceInput({ customerName: "Ama", account1: "12ab" }).errors.account1 !== undefined, true);
  assert.equal(validateLicenceInput({ customerName: "A" }).errors.customerName !== undefined, true);
});

test("licence : « livrée » exige un compte et une date", () => {
  const result = validateLicenceInput({ customerName: "Ama", status: "delivered" });
  assert.equal(result.ok, false);
  assert.ok(result.errors.account1 && result.errors.expiresOn);
});

test("licence : fichier de configuration et expiration", () => {
  const config = buildLicenceConfig({ account_1: "123456", account_2: null, expires_on: "2027-06-30" });
  assert.match(config, /#define LICENSE_ACCOUNT_1 123456/);
  assert.match(config, /#define LICENSE_ACCOUNT_2 0/);
  assert.match(config, /#define LICENSE_EXPIRY_DATE "2027\.06\.30"/);
  assert.throws(() => buildLicenceConfig({ account_1: "1; evil", expires_on: "2027-06-30" }));
  assert.throws(() => buildLicenceConfig({ account_1: "123", expires_on: null }));
  assert.equal(isLicenceExpired("2020-01-01"), true);
  assert.equal(isLicenceExpired("2999-01-01"), false);
});

// ---------- provider ----------

test("provider : manuel par défaut, signature HMAC vérifiée", () => {
  assert.equal(resolvePaymentProvider({}).name, "manual");
  const body = JSON.stringify({ reference: "ord_1", status: "paid" });
  const signature = computeWebhookSignature("secret-de-test", body);
  assert.equal(verifyHmacSignature("secret-de-test", body, signature), true);
  assert.equal(verifyHmacSignature("secret-de-test", body, `sha256=${signature}`), true);
  assert.equal(verifyHmacSignature("autre-secret", body, signature), false);
  assert.equal(verifyHmacSignature("secret-de-test", body + " ", signature), false);
  assert.equal(verifyHmacSignature("secret-de-test", body, ""), false);
});

test("provider http : non configuré tant que clé, https et secret manquent", () => {
  assert.equal(resolvePaymentProvider({ PAYMENT_PROVIDER: "http" }).isConfigured(), false);
  assert.equal(resolvePaymentProvider({ PAYMENT_PROVIDER: "http", PAYMENT_API_BASE_URL: "http://x.test", PAYMENT_API_KEY: "k", PAYMENT_WEBHOOK_SECRET: "s" }).isConfigured(), false);
  assert.equal(resolvePaymentProvider({ PAYMENT_PROVIDER: "http", PAYMENT_API_BASE_URL: "https://x.test", PAYMENT_API_KEY: "k", PAYMENT_WEBHOOK_SECRET: "s" }).isConfigured(), true);
});

test("produits : prix modifiables par variable d'environnement", () => {
  assert.equal(resolveProducts({}).smc_license.amount, 19900);
  assert.equal(resolveProducts({ PAYMENT_PRICE_SMC_LICENSE: "25000" }).smc_license.amount, 25000);
  assert.equal(resolveProducts({ PAYMENT_PRICE_SMC_LICENSE: "-5" }).smc_license.amount, 19900);
});

// ---------- circuit complet ----------

function setup(envOverrides = {}, { loggedIn = true, admin = true } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users (id text PRIMARY KEY, name text, email text, plan text DEFAULT 'free', premium_until text)");
  db.prepare("INSERT INTO users (id,name,email) VALUES (?,?,?)").run("u1", "Ama Test", "ama@test.dev");
  db.prepare("INSERT INTO users (id,name,email) VALUES (?,?,?)").run("u2", "Autre Test", "autre@test.dev");
  PAYMENT_SCHEMA_STATEMENTS.forEach((statement) => db.exec(statement));
  const premiumCalls = [];
  const testRate = { xofPerUsd: 612.81, usdPerXof: 1 / 612.81, source: "test:bceao", publishedAt: "2026-12-18T00:00:00.000Z", fetchedAt: "2026-12-20T00:00:00.000Z" };
  const state = { body: {}, loggedIn, adminLoggedIn: false, userId: "u1", userEmail: "ama@test.dev", plan: "free", role: "user", admin, audit: [], adminAuthStatus: 403, blockAdminFinance: false };
  const routes = createPaymentRoutes({
    env: envOverrides,
    usdXofRateService: { getCurrentExchangeRate: async () => testRate },
    sqlRun: async (sql, params = []) => db.prepare(sql).run(...params),
    sqlGet: async (sql, params = []) => db.prepare(sql).get(...params) || null,
    sqlAll: async (sql, params = []) => db.prepare(sql).all(...params),
    withTransaction: async (work) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = await work({
          run: async (sql, params = []) => db.prepare(sql).run(...params),
          get: async (sql, params = []) => db.prepare(sql).get(...params) || null,
          all: async (sql, params = []) => db.prepare(sql).all(...params),
        });
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    ensureTables: async () => {},
    sendJson: (res, status, data) => { res.status = status; res.body = data; },
    readBody: async () => state.body,
    requireAdmin: async () => (state.admin ? { ok: true, user: { id: "admin1", email: "admin@test.dev" } } : { ok: false, status: state.adminAuthStatus, error: "admin_required" }),
    currentSession: async () => (state.loggedIn ? { user: { id: state.userId, name: state.userId === "u1" ? "Ama Test" : "Autre Test", email: state.userEmail, plan: state.plan, role: state.role } } : null),
    currentAdminSession: async () => (state.adminLoggedIn ? { user: { id: "u1", email: "ama@test.dev", adminRole: "super_admin" } } : null),
    activatePremium: async (userId, days, source) => { premiumCalls.push({ userId, days, source }); },
    publicOrigin: () => "https://site.test",
    logAdminAction: async (_req, _admin, action, target, detail) => { state.audit.push({ action, target, detail }); },
    consumeAdminFinanceAttempt: async () => ({ ok: !state.blockAdminFinance, retryAfterSeconds: 45 }),
    log: () => {},
  });
  async function call(method, path, { body, rawBody, headers = {} } = {}) {
    state.body = body || {};
    const req = Readable.from(rawBody !== undefined ? [Buffer.from(rawBody)] : []);
    req.method = method;
    req.headers = headers;
    const res = { status: 0, body: null, headers: {}, text: null, setHeader(name, value) { this.headers[name] = value; }, writeHead(code, h) { this.status = code; this.headers = h; }, end(content) { this.text = content; } };
    const handled = await routes(req, res, new URL(path, "https://site.test"));
    return { handled, res };
  }
  return { db, call, premiumCalls, state };
}

test("checkout : refuse sans connexion et produit inconnu", async () => {
  const { call, state } = setup({}, { loggedIn: false });
  assert.equal((await call("POST", "/api/payments/checkout", { body: { product: "smc_license" } })).res.status, 401);
  state.loggedIn = true;
  assert.equal((await call("POST", "/api/payments/checkout", { body: { product: "inconnu" } })).res.status, 400);
});

test("licence SMC distincte du Premium : free, premium illimité et session admin peuvent commander", async () => {
  for (const account of [
    { plan: "free", role: "user", loggedIn: true },
    { plan: "premium", role: "user", loggedIn: true },
    { plan: "free", role: "admin", loggedIn: false, adminLoggedIn: true },
  ]) {
    const ctx = setup({ PAYMENT_PROVIDER: "ikeepay_inline", IKEEPAY_PUBLIC_KEY: "pk_public_test" }, { loggedIn: account.loggedIn });
    ctx.state.plan = account.plan;
    ctx.state.role = account.role;
    ctx.state.adminLoggedIn = Boolean(account.adminLoggedIn);
    const { res } = await ctx.call("POST", "/api/payments/checkout", { body: { product: "smc_license" } });
    assert.equal(res.status, 200, `${account.plan}/${account.role} should order the separate SMC product`);
    assert.equal(ctx.db.prepare("SELECT product FROM payment_orders WHERE id=?").get(res.body.ref).product, "smc_license");
  }
});

test("licences : celles créées par l'admin sont liées au membre et visibles dans my-orders", async () => {
  const ctx = setup();
  const created = await ctx.call("POST", "/api/admin/mt5-licenses", { body: {
    userEmail: "Ama@Test.dev", customerName: "Ama Test", whatsapp: "+229 01 97 96 10 67",
    account1: "123456", account2: "654321", expiresOn: "2027-06-30", status: "delivered",
  } });
  assert.equal(created.res.status, 200);
  const mine = await ctx.call("GET", "/api/payments/my-orders");
  assert.equal(mine.res.status, 200);
  assert.ok(mine.res.body.licences.some((licence) => licence.id === created.res.body.id));
});

test("licence UI : indicateur sans état Premium et panneau chargé indépendamment de la config paiement", () => {
  const indicator = readFileSync(new URL("../indicateur-smc.html", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../dashboard.html", import.meta.url), "utf8");
  const script = readFileSync(new URL("../assets/payments.js", import.meta.url), "utf8");
  assert.doesNotMatch(indicator, /data-premium-(?:form|status)/);
  assert.match(dashboard, /data-my-licences-list/);
  assert.match(dashboard, /assets\/payments\.js/);
  assert.ok(script.indexOf("loadMyLicences();") < script.indexOf("if (!config.ok || !config.configured)"));
  assert.match(script, /if \(buttons\.length\) init\(\);\s*else loadMyLicences\(\);/);
  assert.match(script, /Aucune licence pour l'instant/);
});

test("iKeePay inline checkout returns the public checkout URL and creates no order without its public key", async () => {
  const missingKey = setup({ PAYMENT_PROVIDER: "ikeepay_inline", IKEEPAY_SECRET_KEY: "never-in-url" });
  const refused = await missingKey.call("POST", "/api/payments/checkout", { body: { product: "smc_license" } });
  assert.equal(refused.res.status, 503);
  assert.equal(missingKey.db.prepare("SELECT COUNT(*) AS n FROM payment_orders").get().n, 0);

  const ctx = setup({ PAYMENT_PROVIDER: "ikeepay_inline", IKEEPAY_PUBLIC_KEY: "pk_public_test", IKEEPAY_SECRET_KEY: "never-in-url" });
  const checkout = await ctx.call("POST", "/api/payments/checkout", { body: { product: "smc_license" } });
  assert.equal(checkout.res.status, 200);
  assert.equal(checkout.res.body.mode, "inline");
  assert.equal(typeof checkout.res.body.ref, "string");
  const url = new URL(checkout.res.body.payment_url);
  assert.equal(url.origin, "https://ikeepay.com");
  assert.equal(url.pathname, "/checkout/v1/inline");
  assert.equal(url.searchParams.get("pk"), "pk_public_test");
  assert.equal(url.searchParams.get("amount"), "32.47");
  assert.equal(url.searchParams.get("currency"), "USD");
  assert.equal(url.searchParams.get("order_id"), checkout.res.body.ref);
  assert.equal(url.searchParams.get("email"), "ama@test.dev");
  // La licence SMC a sa propre page de suivi : jamais celle de l'abonnement Premium.
  assert.equal(url.searchParams.get("redirect_url"), `https://site.test/indicateur-smc?ref=${checkout.res.body.ref}`);
  assert.equal(checkout.res.body.page, "/indicateur-smc");
  assert.equal(checkout.res.body.amount, 19900);
  assert.equal(checkout.res.body.currency, "XOF");
  assert.equal(checkout.res.body.paymentAmountUsd, 32.47);
  assert.equal(checkout.res.body.paymentCurrency, "USD");
  assert.equal(checkout.res.body.exchangeRateSource, "test:bceao");
  const provider = resolvePaymentProvider({ PAYMENT_PROVIDER: "ikeepay_inline", IKEEPAY_PUBLIC_KEY: "pk_public_test" });
  const fractionalCentAmount = await provider.createCheckout({
    order: { id: "ord_0123456789abcdef", amount: 0.29, currency: "USD" },
    user: { email: "ama@test.dev" }, returnUrl: "https://site.test/paiement?ref=ord_0123456789abcdef",
  });
  assert.equal(new URL(fractionalCentAmount.url).searchParams.get("amount"), "0.29");
  await assert.rejects(provider.createCheckout({ order: { id: "ord_0123456789abcdef", amount: 0.291, currency: "USD" }, user: {}, returnUrl: "https://site.test/paiement" }), /ikeepay_inline_requires_usd_cents/);
  assert.doesNotMatch(checkout.res.body.payment_url, /never-in-url/);
  assert.deepEqual(await resolvePaymentProvider({ PAYMENT_PROVIDER: "ikeepay_inline", IKEEPAY_PUBLIC_KEY: "pk_public_test" }).verifyTransaction(), { enabled: false, verified: false });
  const stored = ctx.db.prepare("SELECT status,amount,currency,original_amount_xof,payment_amount_usd,payment_currency,exchange_rate,exchange_rate_source,exchange_rate_timestamp FROM payment_orders WHERE id=?").get(checkout.res.body.ref);
  assert.equal(stored.status, "pending");
  assert.equal(stored.amount, 19900);
  assert.equal(stored.currency, "XOF");
  assert.equal(stored.original_amount_xof, 19900);
  assert.equal(stored.payment_amount_usd, 32.47);
  assert.equal(stored.payment_currency, "USD");
  assert.equal(stored.exchange_rate_source, "test:bceao");
});

test("API de taux public renvoie la source BCEAO, la date publiée et un taux unique partagé", async () => {
  const ctx = setup();
  const response = await ctx.call("GET", "/api/currency/usd-xof");
  assert.equal(response.res.status, 200);
  assert.equal(response.res.body.xofPerUsd, 612.81);
  assert.equal(response.res.body.usdPerXof, 1 / 612.81);
  assert.equal(response.res.body.source, "test:bceao");
  assert.equal(response.res.body.publishedAt, "2026-12-18T00:00:00.000Z");
});

test("iKeePay inline diagnostics redact URLs and distinguish close, trusted messages, failures, and redirects", () => {
  const url = validateIkeepayCheckoutUrl("https://ikeepay.com/checkout/v1/inline?pk=public-secret-looking&email=client%40test.dev&amount=19900");
  assert.ok(url, "checkout initializes only for the configured HTTPS inline endpoint");
  assert.deepEqual(redactIkeepayCheckoutUrl(url), {
    origin: "https://ikeepay.com", path: "/checkout/v1/inline",
    query: ["pk=<redacted>", "email=<redacted>", "amount=<redacted>"],
  });
  assert.equal(validateIkeepayCheckoutUrl("https://ikeepay.com/checkout/v1/inline/redirect"), null);
  assert.equal(validateIkeepayCheckoutUrl("https://attacker.test/checkout/v1/inline"), null, "unexpected redirect target is not accepted as the checkout URL");

  const frameWindow = {};
  const event = (origin, data, source = frameWindow) => describeIkeepayMessage({ origin, data, source }, frameWindow);
  assert.equal(event("https://ikeepay.com", "ikeepay-close").type, "ikeepay-close", "fast provider close is only a close event");
  assert.match(inlineCheckoutMessage("provider-close", "ord_support"), /fermée.*Aucun paiement n'est confirmé.*ord_support/);
  assert.match(inlineCheckoutMessage("user-close", "ord_support"), /fermée.*Aucun paiement n'est confirmé.*ord_support/);
  assert.equal(event("https://ikeepay.com", { type: "ikeepay-success" }).type, "ikeepay-success");
  const structured = event("https://ikeepay.com", { event: "checkout.closed", status: "cancelled" });
  assert.deepEqual(structured.fields, { type: null, event: "checkout.closed", status: "cancelled" }, "object message fields are inspected without treating status as payment proof");
  assert.equal(structured.type, "unknown", "unconfirmed provider event names never trigger payment handling");
  assert.equal(event("https://ikeepay.com", { status: "client@example.test" }).fields.status, "[redacted:string]", "unexpected personal-looking values are redacted");
  assert.equal(event("https://ikeepay.com", { status: "pk_secretvalue" }).fields.status, "[redacted:string]", "key-like values are redacted");
  assert.equal(event("https://evil.example", "ikeepay-success").trusted, false, "untrusted message is ignored");
  assert.equal(event("https://ikeepay.com", { payload: "unknown shape" }).type, "unknown", "malformed or unknown message is not treated as success");
  assert.equal(event("https://ikeepay.com", "ikeepay-success", {}).trusted, false, "message source must be the iframe");
  assert.match(inlineCheckoutMessage("network-error", "ord_support"), /connexion/);
  assert.match(inlineCheckoutMessage("http-error", "ord_support"), /n'a pas accepté/);
  assert.equal(checkoutFailureKind(0), "network-error");
  assert.equal(checkoutFailureKind(401), "session-expired");
  assert.equal(checkoutFailureKind(503), "configuration-error");
  assert.equal(checkoutFailureKind(502), "http-error");
  assert.equal(classifyIframeLoad(1), "loaded");
  assert.equal(classifyIframeLoad(2), "additional-load");
  assert.doesNotMatch(inlineCheckoutMessage("provider-close", "ord_support"), /payée|livrée|réussie/i, "diagnostic never treats a browser signal as a real payment");
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(server, /frame-src[^\n]*https:\/\/ikeepay\.com/, "CSP permits only the configured provider frame origins");
  assert.match(server, /"\.mjs":\s*"application\/javascript; charset=utf-8"/, "the imported diagnostic module is served with a JavaScript MIME type");
});

test("iKeePay claim is owner-only, rate-limited, idempotent, and never delivers", async () => {
  const ctx = setup({ PAYMENT_PROVIDER: "ikeepay_inline", IKEEPAY_PUBLIC_KEY: "pk_public_test" });
  const checkout = await ctx.call("POST", "/api/payments/checkout", { body: { product: "smc_license" } });
  const ref = checkout.res.body.ref;
  ctx.state.userId = "u2"; ctx.state.userEmail = "autre@test.dev";
  assert.equal((await ctx.call("POST", "/api/payments/claim", { body: { ref } })).res.status, 404);
  assert.equal((await ctx.call("GET", `/api/payments/status?ref=${ref}`)).res.status, 404);
  ctx.state.userId = "u1"; ctx.state.userEmail = "ama@test.dev";
  const claim = await ctx.call("POST", "/api/payments/claim", { body: { ref } });
  assert.equal(claim.res.status, 200);
  assert.equal(claim.res.body.status, "review");
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id=?").get(ref).status, "review");
  assert.ok(JSON.parse(ctx.db.prepare("SELECT meta FROM payment_orders WHERE id=?").get(ref).meta).clientPaymentClaim.reportedAt);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 0);
  assert.equal(ctx.premiumCalls.length, 0);
  const notification = ctx.db.prepare("SELECT kind,target,detail FROM admin_notifications WHERE target=?").get(ref);
  assert.equal(notification.kind, "payment_claimed");
  assert.equal(JSON.parse(notification.detail).email, "ama@test.dev");
  assert.equal((await ctx.call("POST", "/api/payments/claim", { body: { ref } })).res.body.alreadyClaimed, true);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM admin_notifications WHERE target=?").get(ref).n, 1);
  for (let attempt = 0; attempt < 3; attempt += 1) assert.equal((await ctx.call("POST", "/api/payments/claim", { body: { ref } })).res.status, 200);
  assert.equal((await ctx.call("POST", "/api/payments/claim", { body: { ref } })).res.status, 429);
  const status = await ctx.call("GET", `/api/payments/status?ref=${ref}`);
  assert.equal(status.res.status, 200);
  assert.equal(status.res.body.status, "review");
  assert.equal(status.res.body.total, 19900);
  assert.equal(status.res.body.payment_url.startsWith("https://ikeepay.com/checkout/v1/inline?"), true);
  const manual = await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId: ref } });
  assert.equal(manual.res.status, 200);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses WHERE order_id=?").get(ref).n, 1);
  const paidStatus = await ctx.call("GET", `/api/payments/status?ref=${ref}`);
  assert.equal(paidStatus.res.body.status, "paid");
  assert.equal(paidStatus.res.body.delivery.kind, "smc_license");
});

test("iKeePay inline webhook requires token and exact USD snapshot, then delivers only once", async () => {
  const ctx = setup({ PAYMENT_PROVIDER: "ikeepay_inline", IKEEPAY_PUBLIC_KEY: "pk_public_test", IKEEPAY_WEBHOOK_TOKEN: "inline-token" });
  const createOrder = async () => (await ctx.call("POST", "/api/payments/checkout", { body: { product: "smc_license" } })).res.body.ref;
  const missingAmountRef = await createOrder();
  const missingAmountBody = JSON.stringify({ reference: missingAmountRef, status: "success", currency: "USD" });
  assert.equal((await ctx.call("POST", "/api/payments/webhook", { rawBody: missingAmountBody })).res.status, 401);
  const missingAmount = await ctx.call("POST", "/api/payments/webhook?k=inline-token", { rawBody: missingAmountBody });
  assert.equal(missingAmount.res.body.review, true);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id=?").get(missingAmountRef).status, "review");

  const fractionalAmountRef = await createOrder();
  const fractionalAmount = await ctx.call("POST", "/api/payments/webhook?k=inline-token", {
    rawBody: JSON.stringify({ reference: fractionalAmountRef, status: "success", amount: 32.471, currency: "USD" }),
  });
  assert.equal(fractionalAmount.res.body.review, true);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id=?").get(fractionalAmountRef).status, "review");

  const wrongAmountRef = await createOrder();
  const wrongAmount = await ctx.call("POST", "/api/payments/webhook?k=inline-token", {
    rawBody: JSON.stringify({ reference: wrongAmountRef, status: "success", amount: 32.48, currency: "USD" }),
  });
  assert.equal(wrongAmount.res.body.review, true);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id=?").get(wrongAmountRef).status, "review");

  const wrongCurrencyRef = await createOrder();
  const wrongCurrency = await ctx.call("POST", "/api/payments/webhook?k=inline-token", {
    rawBody: JSON.stringify({ reference: wrongCurrencyRef, status: "success", amount: 32.47, currency: "XOF" }),
  });
  assert.equal(wrongCurrency.res.body.review, true);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id=?").get(wrongCurrencyRef).status, "review");

  const paidRef = await createOrder();
  const paidBody = JSON.stringify({ reference: paidRef, status: "success", amount: 32.47, currency: "USD" });
  const paid = await ctx.call("POST", "/api/payments/webhook?k=inline-token", { rawBody: paidBody });
  assert.equal(paid.res.status, 200);
  assert.equal((await ctx.call("POST", "/api/payments/webhook?k=inline-token", { rawBody: paidBody })).res.status, 200);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id=?").get(paidRef).status, "paid");
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses WHERE order_id=?").get(paidRef).n, 1);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);

  // Journal des webhooks : chaque appel est noté (jeton refusé, à vérifier, payé), corps masqué.
  const journal = await ctx.call("GET", "/api/admin/orders/webhooks");
  assert.equal(journal.res.status, 200);
  const results = journal.res.body.webhooks.map((entry) => entry.result);
  assert.ok(results.includes("invalid_token"), "le jeton refusé doit être noté");
  assert.ok(results.some((result) => result.startsWith("review_montant")), "le montant différent doit être noté");
  assert.ok(results.includes("paid"), "le paiement confirmé doit être noté");
  const noted = journal.res.body.webhooks.find((entry) => entry.result === "paid");
  assert.equal(noted.orderId, paidRef);
  assert.ok(!JSON.stringify(journal.res.body).includes("inline-token"), "le jeton ne doit jamais apparaître dans le journal");
});

test("mode manuel : commande, validation admin, licence créée une seule fois", async () => {
  const { call, db, premiumCalls, state } = setup();
  const checkout = await call("POST", "/api/payments/checkout", { body: { product: "smc_license", whatsapp: "+229 01 97 96 10 67" } });
  assert.equal(checkout.res.status, 200);
  assert.equal(checkout.res.body.mode, "manual");
  const orderId = checkout.res.body.orderId;

  // Un second clic réutilise la même commande.
  const again = await call("POST", "/api/payments/checkout", { body: { product: "smc_license" } });
  assert.equal(again.res.body.orderId, orderId);

  const paid = await call("POST", "/api/admin/orders/mark-paid", { body: { orderId } });
  assert.equal(paid.res.status, 200);
  assert.equal(paid.res.body.fulfilled, true);
  assert.equal(state.audit.at(-1).action, "order_marked_paid_manual");
  const second = await call("POST", "/api/admin/orders/mark-paid", { body: { orderId } });
  assert.equal(second.res.status, 409);
  assert.equal(JSON.parse(db.prepare("SELECT meta FROM payment_orders WHERE id = ?").get(orderId).meta).manualConfirmation.confirmedBy, "admin@test.dev");

  const licences = db.prepare("SELECT * FROM mt5_licenses").all();
  assert.equal(licences.length, 1);
  assert.equal(licences[0].status, "draft");
  assert.equal(licences[0].whatsapp, "+229 01 97 96 10 67");
  assert.equal(premiumCalls.length, 0);
});

test("premium : activé une seule fois par commande", async () => {
  const { call, premiumCalls } = setup();
  const { res } = await call("POST", "/api/payments/checkout", { body: { product: "premium_monthly" } });
  assert.equal((await call("POST", "/api/admin/orders/mark-paid", { body: { orderId: res.body.orderId } })).res.status, 200);
  assert.equal((await call("POST", "/api/admin/orders/mark-paid", { body: { orderId: res.body.orderId } })).res.status, 409);
  assert.deepEqual(premiumCalls, [{ userId: "u1", days: 30, source: "payment" }]);
});

test("admin : routes protégées", async () => {
  const { call, state } = setup();
  state.admin = false;
  assert.equal((await call("GET", "/api/admin/orders")).res.status, 403);
  assert.equal((await call("GET", "/api/admin/mt5-licenses")).res.status, 403);
  assert.equal((await call("GET", "/api/admin/v2/finance/summary")).res.status, 403);
  assert.equal((await call("POST", "/api/admin/orders/mark-paid", { body: { orderId: "x" } })).res.status, 403);
  state.adminAuthStatus = 401;
  assert.equal((await call("GET", "/api/admin/v2/finance/summary")).res.status, 401);
});

test("licences admin : création, validation, fichier de configuration", async () => {
  const { call } = setup();
  const bad = await call("POST", "/api/admin/mt5-licenses", { body: { customerName: "Ama", account1: "abc" } });
  assert.equal(bad.res.status, 400);
  const created = await call("POST", "/api/admin/mt5-licenses", { body: { customerName: "Ama", whatsapp: "+22901979610", account1: "555", expiresOn: "2027-12-31", status: "delivered", userEmail: "ama@test.dev" } });
  assert.equal(created.res.status, 200);
  const id = created.res.body.id;
  const file = await call("GET", `/api/admin/mt5-licenses/config?id=${id}`);
  assert.equal(file.res.status, 200);
  assert.match(file.res.text, /LICENSE_ACCOUNT_1 555/);
  assert.match(file.res.headers["Content-Disposition"], /attachment; filename="licence-lic_[a-f0-9]+\.mqh"/);
  await call("POST", "/api/admin/mt5-licenses/update", { body: { id, customerName: "Ama", account1: "555", expiresOn: "2027-12-31", status: "disabled" } });
  assert.equal((await call("GET", `/api/admin/mt5-licenses/config?id=${id}`)).res.status, 409);
});

test("audit des licences : création, modification, configuration et suppression sans compte complet", async () => {
  const ctx = setup();
  const payload = { customerName: "Client", account1: "99887766", expiresOn: "2027-12-31", status: "draft" };
  const created = await ctx.call("POST", "/api/admin/mt5-licenses", { body: payload });
  const id = created.res.body.id;
  assert.equal(created.res.status, 200);
  assert.equal((await ctx.call("POST", "/api/admin/mt5-licenses/update", { body: { ...payload, id, status: "delivered" } })).res.status, 200);
  assert.equal((await ctx.call("GET", `/api/admin/mt5-licenses/config?id=${id}`)).res.status, 200);
  assert.equal((await ctx.call("POST", "/api/admin/mt5-licenses/delete", { body: { id } })).res.status, 200);
  assert.deepEqual(ctx.state.audit.map((entry) => entry.action), ["mt5_license_created", "mt5_license_updated", "mt5_license_config_downloaded", "mt5_license_deleted"]);
  assert.equal(JSON.stringify(ctx.state.audit).includes("99887766"), false);
});

test("admin finance : résumé agrégé, pagination et refus de marquer une commande annulée", async () => {
  const ctx = setup();
  const now = new Date().toISOString();
  ctx.db.prepare("INSERT INTO payment_orders (id,user_id,product,amount,currency,status,provider,meta,created_at,updated_at,paid_at) VALUES (?,?,?,?,?,'paid','manual','{}',?,?,?)")
    .run("paid1", "u1", "premium_monthly", 1200, "XOF", now, now, now);
  const summary = await ctx.call("GET", "/api/admin/v2/finance/summary");
  assert.equal(summary.res.status, 200);
  assert.equal(summary.res.body.revenue30d, 1200);
  assert.equal(summary.res.body.paidCount, 1);
  assert.equal(summary.res.body.series14d.length, 14);
  assert.equal(summary.res.body.byCurrency.XOF, 1200);
  ctx.state.blockAdminFinance = true;
  const limited = await ctx.call("GET", "/api/admin/v2/finance/summary");
  assert.equal(limited.res.status, 429);
  ctx.state.blockAdminFinance = false;
  assert.equal((await ctx.call("GET", "/api/admin/orders?limit=0")).res.status, 400);
  assert.equal((await ctx.call("GET", "/api/admin/orders?before=bad")).res.status, 400);
  const cursorA = new Date(Date.now() - 1000).toISOString();
  const cursorB = new Date(Date.now() - 2000).toISOString();
  ctx.db.prepare("INSERT INTO payment_orders (id,user_id,product,amount,currency,status,provider,meta,created_at,updated_at) VALUES (?, 'u1','premium_monthly',1,'XOF','pending','manual','{}',?,?)")
    .run("page_a", cursorA, cursorA);
  ctx.db.prepare("INSERT INTO payment_orders (id,user_id,product,amount,currency,status,provider,meta,created_at,updated_at) VALUES (?, 'u1','premium_monthly',1,'XOF','pending','manual','{}',?,?)")
    .run("page_b", cursorB, cursorB);
  const firstPage = await ctx.call("GET", "/api/admin/orders?limit=1");
  assert.equal(firstPage.res.body.orders.length, 1);
  assert.ok(firstPage.res.body.nextBefore);
  const secondPage = await ctx.call("GET", `/api/admin/orders?limit=1&before=${firstPage.res.body.nextBefore}`);
  assert.equal(secondPage.res.status, 200);
  assert.notEqual(secondPage.res.body.orders[0].id, firstPage.res.body.orders[0].id);
  const checkout = await ctx.call("POST", "/api/payments/checkout", { body: { product: "premium_monthly" } });
  const orderId = checkout.res.body.orderId;
  assert.equal((await ctx.call("POST", "/api/admin/orders/cancel", { body: { orderId } })).res.status, 200);
  assert.equal(ctx.state.audit.at(-1).action, "order_cancelled");
  assert.equal((await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId } })).res.status, 409);
  assert.equal(ctx.premiumCalls.length, 0);
});

const HTTP_ENV = { PAYMENT_PROVIDER: "http", PAYMENT_API_BASE_URL: "https://pay.test", PAYMENT_API_KEY: "k", PAYMENT_WEBHOOK_SECRET: "whsec_test" };

function signedWebhook(payload) {
  const rawBody = JSON.stringify(payload);
  return { rawBody, headers: { "x-signature": computeWebhookSignature("whsec_test", rawBody) } };
}

async function orderForHttp(ctx, product = "smc_license") {
  const now = new Date().toISOString();
  const id = `ord_${Math.random().toString(16).slice(2, 10)}`;
  const amount = resolveProducts({})[product].amount;
  ctx.db.prepare("INSERT INTO payment_orders (id, user_id, product, amount, currency, status, provider, meta, created_at, updated_at) VALUES (?, 'u1', ?, ?, 'XOF', 'pending', 'http', '{}', ?, ?)").run(id, product, amount, now, now);
  return { id, amount };
}

test("webhook : signature valide livre la commande, une seule fois", async () => {
  const ctx = setup(HTTP_ENV);
  const order = await orderForHttp(ctx);
  const hook = signedWebhook({ reference: order.id, status: "paid", amount: order.amount, id: "tx_1" });
  const first = await ctx.call("POST", "/api/payments/webhook", hook);
  assert.equal(first.res.status, 200);
  const replay = await ctx.call("POST", "/api/payments/webhook", hook);
  assert.equal(replay.res.status, 200);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);
  assert.equal(ctx.db.prepare("SELECT provider_ref FROM payment_orders WHERE id = ?").get(order.id).provider_ref, "tx_1");
});

test("webhook : signature invalide, corps modifié et mode manuel refusés", async () => {
  const ctx = setup(HTTP_ENV);
  const order = await orderForHttp(ctx);
  const hook = signedWebhook({ reference: order.id, status: "paid" });
  assert.equal((await ctx.call("POST", "/api/payments/webhook", { rawBody: hook.rawBody, headers: { "x-signature": "0".repeat(64) } })).res.status, 401);
  assert.equal((await ctx.call("POST", "/api/payments/webhook", { rawBody: hook.rawBody.replace("paid", "PAID "), headers: hook.headers })).res.status, 401);
  assert.equal((await ctx.call("POST", "/api/payments/webhook", { rawBody: hook.rawBody })).res.status, 401);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(order.id).status, "pending");
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 0);
  const manual = setup();
  assert.equal((await manual.call("POST", "/api/payments/webhook", hook)).res.status, 404);
});

test("webhook : statut non payé ignoré, montant différent mis en vérification", async () => {
  const ctx = setup(HTTP_ENV);
  const order = await orderForHttp(ctx);
  const pending = await ctx.call("POST", "/api/payments/webhook", signedWebhook({ reference: order.id, status: "pending" }));
  assert.equal(pending.res.body.ignored, true);
  const wrong = await ctx.call("POST", "/api/payments/webhook", signedWebhook({ reference: order.id, status: "paid", amount: 1 }));
  assert.equal(wrong.res.body.review, true);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(order.id).status, "review");
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 0);
  // L'admin peut encore valider après vérification manuelle.
  const forced = await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId: order.id } });
  assert.equal(forced.res.status, 200);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);

  for (const payload of [
    { status: "paid" },
    { status: "paid", amount: order.amount, currency: "EUR", product: order.product },
    { status: "paid", amount: order.amount, currency: "XOF", product: "premium_monthly" },
  ]) {
    const candidate = await orderForHttp(ctx);
    const result = await ctx.call("POST", "/api/payments/webhook", signedWebhook({ reference: candidate.id, ...payload }));
    assert.equal(result.res.body.review, true);
    assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(candidate.id).status, "review");
  }
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);
});

test("checkout http : indisponible tant que le service n'est pas configuré", async () => {
  const ctx = setup({ PAYMENT_PROVIDER: "http" });
  const { res } = await ctx.call("POST", "/api/payments/checkout", { body: { product: "premium_monthly" } });
  assert.equal(res.status, 503);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM payment_orders").get().n, 0);
});

test("config publique : aucun secret exposé", async () => {
  const { res } = await setup(HTTP_ENV).call("GET", "/api/payments/config");
  const serialized = JSON.stringify(res.body);
  assert.equal(res.body.configured, true);
  assert.equal(serialized.includes("whsec_test"), false);
  assert.equal(serialized.includes("pay.test"), false);
});

test("routes sans rapport : ignorées par le routeur", async () => {
  const { handled } = await setup().call("GET", "/api/me");
  assert.equal(handled, false);
});

test("catalogue : public, admin protÃ©gÃ© et validations", async () => {
  const ctx = setup();
  const catalog = await ctx.call("GET", "/api/catalog");
  assert.equal(catalog.res.status, 200);
  assert.ok(catalog.res.body.products.some((item) => item.id === "premium_monthly" && item.amount));
  assert.deepEqual(Object.keys(catalog.res.body.products[0]).sort(), ["amount", "currency", "id", "label"]);
  ctx.state.admin = false;
  assert.equal((await ctx.call("GET", "/api/admin/v2/catalog")).res.status, 403);
  assert.equal((await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { label: "Test", kind: "premium_days", days: 2, amount: 50, currency: "EUR", active: true } })).res.status, 403);
  ctx.state.admin = true;
  assert.equal((await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { label: "X", kind: "premium_days", days: 2, amount: 50, currency: "EUR", active: true } })).res.status, 400);
  const saved = await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { label: "Test Premium", kind: "premium_days", days: 2, amount: 50, currency: "EUR", active: true } });
  assert.equal(saved.res.status, 200);
  assert.equal(saved.res.body.product.id, "test-premium");
  assert.equal((await ctx.call("POST", "/api/admin/v2/catalog/promo", { body: { mode: "code", code: "BAD", type: "percent", value: 100, products: [], maxUses: 0, active: true } })).res.status, 400);
});

test("campagne publique : anonyme, période exacte, dernière campagne active seulement", async () => {
  const ctx = setup({}, { loggedIn: false });
  const now = Date.now();
  const add = (id, start, end, theme = "noel") => ctx.db.prepare("INSERT INTO campaigns (id,name,theme,pill,title,highlight,text,cta_label,cta_href,badge,starts_at,ends_at,promo_id,enabled,show_cards,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,?,?)")
    .run(id, id, theme, "offre", "titre", "", "texte", "Voir", "/#pricing", "", new Date(start).toISOString(), new Date(end).toISOString(), null, new Date(now).toISOString(), new Date(now).toISOString());
  add("old", now - 20_000, now + 20_000);
  add("new", now - 5_000, now + 15_000, "nouvel-an");
  add("future", now + 30_000, now + 60_000);
  add("expired", now - 60_000, now - 30_000);
  const active = await ctx.call("GET", "/api/campaigns/active");
  assert.equal(active.res.status, 200);
  assert.equal(active.res.headers["Cache-Control"], "public, max-age=60");
  assert.equal(active.res.body.campaign.theme, "nouvel-an");
  assert.deepEqual(Object.keys(active.res.body.campaign).sort(), ["badge", "ctaHref", "ctaLabel", "endsAt", "highlight", "pill", "showCards", "text", "theme", "title"]);
  ctx.db.prepare("UPDATE campaigns SET starts_at = ?, ends_at = ? WHERE id = 'new'").run(new Date(now + 30_000).toISOString(), new Date(now + 60_000).toISOString());
  assert.equal((await ctx.call("GET", "/api/campaigns/active")).res.body.campaign.theme, "noel");
  ctx.db.prepare("UPDATE campaigns SET ends_at = ? WHERE id = 'old'").run(new Date(now - 1).toISOString());
  assert.equal((await ctx.call("GET", "/api/campaigns/active")).res.body.campaign, null);
});

test("catalogue public : réduction seulement si la promo automatique active est liée à la campagne", async () => {
  const ctx = setup();
  const now = new Date().toISOString();
  ctx.db.prepare("INSERT INTO promos (id,code,mode,type,value,products,starts_at,ends_at,max_uses,used,banner,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("promo-campaign", "SEASON", "auto", "percent", 10, JSON.stringify(["smc_license"]), null, null, 0, 0, "", 1, now, now);
  const campaign = (promoId) => ctx.db.prepare("INSERT INTO campaigns (id,name,theme,title,starts_at,ends_at,promo_id,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,1,?,?)")
    .run("season", "Season", "noel", "Title", new Date(Date.now() - 1000).toISOString(), new Date(Date.now() + 60_000).toISOString(), promoId, now, now);
  campaign(null);
  let catalog = await ctx.call("GET", "/api/catalog");
  assert.equal(catalog.res.body.products.find((item) => item.id === "smc_license").discountedAmount, undefined);
  ctx.db.prepare("UPDATE campaigns SET promo_id = 'promo-campaign' WHERE id='season'").run();
  catalog = await ctx.call("GET", "/api/catalog");
  assert.equal(catalog.res.body.products.find((item) => item.id === "smc_license").discountedAmount, 17910);
});

test("campagnes admin : permission, validations, activation et journalisation", async () => {
  const ctx = setup();
  const base = { name: "Fêtes", theme: "noel", pill: "Offre", title: "Noël", highlight: "", text: "Trader avec méthode", ctaLabel: "Voir", ctaHref: "/#pricing", badge: "", startsAt: new Date(Date.now() - 1000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString(), promoId: null, enabled: false, showCards: true };
  ctx.state.admin = false;
  assert.equal((await ctx.call("GET", "/api/admin/v2/campaigns")).res.status, 403);
  ctx.state.admin = true;
  const badTheme = await ctx.call("POST", "/api/admin/v2/campaigns/save", { body: { ...base, theme: "inconnu" } });
  assert.equal(badTheme.res.status, 400);
  const badLink = await ctx.call("POST", "/api/admin/v2/campaigns/save", { body: { ...base, ctaHref: "javascript:alert(1)" } });
  assert.equal(badLink.res.status, 400);
  const badDates = await ctx.call("POST", "/api/admin/v2/campaigns/save", { body: { ...base, startsAt: base.endsAt, endsAt: base.startsAt } });
  assert.equal(badDates.res.status, 400);
  const noPromo = await ctx.call("POST", "/api/admin/v2/campaigns/save", { body: { ...base, badge: "-20 %" } });
  assert.equal(noPromo.res.status, 400);
  assert.match(noPromo.res.body.message, /liée à une promotion du catalogue/);
  const saved = await ctx.call("POST", "/api/admin/v2/campaigns/save", { body: base });
  assert.equal(saved.res.status, 200);
  assert.equal((await ctx.call("POST", "/api/admin/v2/campaigns/toggle", { body: { id: saved.res.body.id, enabled: true } })).res.status, 200);
  const listed = await ctx.call("GET", "/api/admin/v2/campaigns");
  assert.equal(listed.res.body.campaigns[0].enabled, true);
  assert.deepEqual(listed.res.body.promos, []);
  assert.ok(ctx.state.audit.some((entry) => entry.action === "campaign_saved"));
  assert.ok(ctx.state.audit.some((entry) => entry.action === "campaign_toggled"));
});

test("promo : prix snapshot et consommation idempotente", async () => {
  const ctx = setup();
  const stamp = new Date().toISOString();
  ctx.db.prepare("INSERT INTO promos (id,code,mode,type,value,products,starts_at,ends_at,max_uses,used,banner,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("prm_0123456789abcdef", "SAVE20", "code", "percent", 20, JSON.stringify(["premium_monthly"]), null, null, 1, 0, "Promo test", 1, stamp, stamp);
  const valid = await ctx.call("POST", "/api/promo/check", { body: { code: "SAVE20", product: "premium_monthly" } });
  assert.equal(valid.res.status, 200);
  assert.equal(valid.res.body.valid, true);
  assert.equal(valid.res.body.amount, 5240);
  assert.equal((await ctx.call("POST", "/api/promo/check", { body: { code: "UNKNOWN", product: "premium_monthly" } })).res.body.valid, false);
  assert.equal((await ctx.call("POST", "/api/promo/check", { body: { code: "SAVE20", product: "not-a-product" } })).res.body.valid, false);
  const checkout = await ctx.call("POST", "/api/payments/checkout", { body: { product: "premium_monthly", promoCode: "SAVE20" } });
  assert.equal(checkout.res.status, 200);
  const orderId = checkout.res.body.orderId;
  const savedOrder = ctx.db.prepare("SELECT amount,meta FROM payment_orders WHERE id=?").get(orderId);
  assert.equal(savedOrder.amount, 5240);
  assert.equal(JSON.parse(savedOrder.meta).baseAmount, 6550);
  ctx.db.prepare("UPDATE catalog_products SET amount=9999 WHERE id='premium_monthly'").run();
  await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId } });
  await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId } });
  assert.equal(ctx.db.prepare("SELECT used FROM promos WHERE code='SAVE20'").get().used, 1);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM promo_redemptions WHERE order_id=?").get(orderId).n, 1);
});

test("provider iKeePay : variables IKEEPAY_*, clé publique en en-tête, non configuré sans URL", async () => {
  assert.equal(resolvePaymentProvider({ PAYMENT_PROVIDER: "ikeepay", IKEEPAY_SECRET_KEY: "sk", IKEEPAY_PUBLIC_KEY: "pk", IKEEPAY_WEBHOOK_TOKEN: "tok" }).isConfigured(), false);
  const env = { PAYMENT_PROVIDER: "ikeepay", IKEEPAY_API_BASE_URL: "https://api.ikeepay.test", IKEEPAY_SECRET_KEY: "sk", IKEEPAY_PUBLIC_KEY: "pk", IKEEPAY_WEBHOOK_TOKEN: "tok" };
  const provider = resolvePaymentProvider(env);
  assert.equal(provider.name, "ikeepay");
  assert.equal(provider.isConfigured(), true);
  const realFetch = globalThis.fetch;
  let seen;
  globalThis.fetch = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ checkout_url: "https://pay.ikeepay.test/c/1", id: "tx1" }), { status: 200 }); };
  try {
    const out = await provider.createCheckout({ order: { id: "o1", amount: 100, currency: "XOF", product: "smc_license" }, product: { label: "SMC" }, user: { email: "a@b.c" }, returnUrl: "https://x.test/r", callbackUrl: "https://x.test/cb" });
    assert.equal(out.url, "https://pay.ikeepay.test/c/1");
    assert.equal(seen.init.headers["X-Public-Key"], "pk");
    assert.equal(seen.init.headers.Authorization, "Bearer sk");
  } finally { globalThis.fetch = realFetch; }
  const body = JSON.stringify({ data: { transaction: { state: "SUCCESS", ref: "ord_0123456789abcdef", amount: 100 } } });
  const ok = await provider.verifyWebhook({ headers: {}, rawBody: body, query: new URLSearchParams("k=tok") });
  assert.equal(ok.ok, true);
  assert.equal(ok.orderId, "ord_0123456789abcdef");
  assert.equal(ok.paid, true);
  assert.equal(ok.amount, 100);
  const bad = await provider.verifyWebhook({ headers: {}, rawBody: body, query: new URLSearchParams("k=autre") });
  assert.equal(bad.error, "invalid_token");
  assert.equal((await provider.verifyWebhook({ headers: {}, rawBody: body })).error, "invalid_token");
});

test("iKeePay webhook with both credentials requires the URL token and HMAC signature", async () => {
  const provider = resolvePaymentProvider({
    PAYMENT_PROVIDER: "ikeepay", IKEEPAY_API_BASE_URL: "https://api.ikeepay.test", IKEEPAY_SECRET_KEY: "sk",
    IKEEPAY_WEBHOOK_TOKEN: "tok", IKEEPAY_WEBHOOK_SECRET: "whsec_test",
  });
  const rawBody = JSON.stringify({ status: "success", reference: "ord_0123456789abcdef", amount: 19900 });
  const signature = computeWebhookSignature("whsec_test", rawBody);
  const query = new URLSearchParams("k=tok");
  assert.equal((await provider.verifyWebhook({ headers: { "x-signature": signature }, rawBody, query })).ok, true);
  assert.equal((await provider.verifyWebhook({ headers: {}, rawBody, query })).error, "invalid_signature");
  assert.equal((await provider.verifyWebhook({ headers: { "x-signature": signature }, rawBody, query: new URLSearchParams("k=bad") })).error, "invalid_token");
});

test("compte client : le membre renseigne ses comptes MT5 sur sa propre licence seulement", async () => {
  const { call, db, state } = setup();
  const { res } = await call("POST", "/api/payments/checkout", { body: { product: "smc_license" } });
  await call("POST", "/api/admin/orders/mark-paid", { body: { orderId: res.body.orderId } });
  const lic = db.prepare("SELECT * FROM mt5_licenses").get();
  const url = "/api/payments/my-licence/accounts";

  const bad = await call("POST", url, { body: { id: lic.id, account1: "abc" } });
  assert.equal(bad.res.status, 400);
  const none = await call("POST", url, { body: { id: lic.id } });
  assert.equal(none.res.status, 400);
  const same = await call("POST", url, { body: { id: lic.id, account1: "555", account2: "555" } });
  assert.equal(same.res.status, 400);

  const ok = await call("POST", url, { body: { id: lic.id, account1: "555", account2: "777", whatsapp: "+22901979610" } });
  assert.equal(ok.res.status, 200);
  const after = db.prepare("SELECT * FROM mt5_licenses WHERE id = ?").get(lic.id);
  assert.equal(after.account_1, "555");
  assert.equal(after.account_2, "777");
  assert.equal(after.status, "draft");

  // Licence d'un autre membre : introuvable. Licence déjà préparée : verrouillée.
  db.prepare("UPDATE mt5_licenses SET user_id = 'autre' WHERE id = ?").run(lic.id);
  assert.equal((await call("POST", url, { body: { id: lic.id, account1: "9" } })).res.status, 404);
  db.prepare("UPDATE mt5_licenses SET user_id = 'u1', status = 'delivered' WHERE id = ?").run(lic.id);
  assert.equal((await call("POST", url, { body: { id: lic.id, account1: "9" } })).res.status, 409);

  state.loggedIn = false;
  assert.equal((await call("POST", url, { body: { id: lic.id, account1: "9" } })).res.status, 401);
  assert.equal((await call("GET", url)).res.status, 405);
});

test("webhook iKeePay de bout en bout : jeton dans l'adresse, commande payée une seule fois", async () => {
  const env = { PAYMENT_PROVIDER: "ikeepay", IKEEPAY_API_BASE_URL: "https://api.ikeepay.test", IKEEPAY_SECRET_KEY: "sk", IKEEPAY_PUBLIC_KEY: "pk", IKEEPAY_WEBHOOK_TOKEN: "tok" };
  const { call, db } = setup(env);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ checkout_url: "https://pay.ikeepay.test/c/1" }), { status: 200 });
  let orderId;
  try {
    const checkout = await call("POST", "/api/payments/checkout", { body: { product: "smc_license" } });
    assert.equal(checkout.res.status, 200);
    orderId = checkout.res.body.orderId;
  } finally { globalThis.fetch = realFetch; }
  const raw = JSON.stringify({ status: "success", metadata: { ref: orderId }, amount: 19900 });
  assert.equal((await call("POST", "/api/payments/webhook", { rawBody: raw })).res.status, 401);
  assert.equal((await call("POST", "/api/payments/webhook?k=faux", { rawBody: raw })).res.status, 401);
  assert.equal((await call("POST", "/api/payments/webhook?k=tok", { rawBody: raw })).res.status, 200);
  await call("POST", "/api/payments/webhook?k=tok", { rawBody: raw });
  assert.equal(db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(orderId).status, "paid");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);
});


test("prix barré : enregistré par l'admin, exposé au public, toujours supérieur au prix de vente", async () => {
  const ctx = setup();
  const bad = await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { id: "premium_monthly", label: "Premium", kind: "premium_days", days: 30, amount: 3000, compareAt: 3000, currency: "XOF", active: true } });
  assert.equal(bad.res.status, 400);
  assert.equal(bad.res.body.error, "invalid_compare_at");
  const ok = await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { id: "premium_monthly", label: "Premium", kind: "premium_days", days: 30, amount: 3000, compareAt: 9000, currency: "XOF", active: true } });
  assert.equal(ok.res.status, 200);
  assert.equal(ok.res.body.product.compareAt, 9000);
  const catalog = await ctx.call("GET", "/api/catalog");
  const premium = catalog.res.body.products.find((item) => item.id === "premium_monthly");
  assert.equal(premium.amount, 3000);
  assert.equal(premium.compareAt, 9000);
  // Sans prix barré, le champ n'apparaît pas du tout.
  assert.equal(catalog.res.body.products.find((item) => item.id === "smc_license").compareAt, undefined);
  const cleared = await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { id: "premium_monthly", label: "Premium", kind: "premium_days", days: 30, amount: 3000, compareAt: "", currency: "XOF", active: true } });
  assert.equal(cleared.res.body.product.compareAt, null);
});

test("pack Premium + SMC : une commande livre l'abonnement et la licence, une seule fois", async () => {
  const ctx = setup();
  const noDays = await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { label: "Pack Noël", kind: "pack_premium_smc", days: 0, amount: 5000, currency: "XOF", active: true } });
  assert.equal(noDays.res.status, 400);
  const saved = await ctx.call("POST", "/api/admin/v2/catalog/product", { body: { label: "Pack Noël", kind: "pack_premium_smc", days: 30, amount: 5000, compareAt: 24000, currency: "XOF", active: true } });
  assert.equal(saved.res.status, 200);
  const id = saved.res.body.product.id;
  const checkout = await ctx.call("POST", "/api/payments/checkout", { body: { product: id, whatsapp: "+229 01 97 96 10 67" } });
  assert.equal(checkout.res.status, 200);
  const orderId = checkout.res.body.orderId;
  assert.equal((await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId } })).res.status, 200);
  assert.equal((await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId } })).res.status, 409);
  assert.deepEqual(ctx.premiumCalls, [{ userId: "u1", days: 30, source: "payment" }]);
  const licences = ctx.db.prepare("SELECT * FROM mt5_licenses WHERE order_id = ?").all(orderId);
  assert.equal(licences.length, 1);
  assert.equal(licences[0].status, "draft");
  assert.equal(licences[0].whatsapp, "+229 01 97 96 10 67");
});
