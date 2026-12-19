// Tests des commandes, du paiement et des licences MT5.
// Pas de serveur ni de réseau : le routeur de payments.mjs est appelé directement
// avec une base SQLite en mémoire et de faux req/res.
// Lancer : node --test scripts/payments-tests.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { createPaymentRoutes, PAYMENT_SCHEMA_STATEMENTS, resolveProducts } from "../payments.mjs";
import { computeWebhookSignature, resolvePaymentProvider, verifyHmacSignature } from "../payment-providers.mjs";
import { buildLicenceConfig, isLicenceExpired, validateLicenceInput } from "../licences.mjs";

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
  db.exec("CREATE TABLE users (id text PRIMARY KEY, name text, email text)");
  db.prepare("INSERT INTO users VALUES (?, ?, ?)").run("u1", "Ama Test", "ama@test.dev");
  PAYMENT_SCHEMA_STATEMENTS.forEach((statement) => db.exec(statement));
  const premiumCalls = [];
  const state = { body: {}, loggedIn, admin };
  const routes = createPaymentRoutes({
    env: envOverrides,
    sqlRun: async (sql, params = []) => db.prepare(sql).run(...params),
    sqlGet: async (sql, params = []) => db.prepare(sql).get(...params) || null,
    sqlAll: async (sql, params = []) => db.prepare(sql).all(...params),
    ensureTables: async () => {},
    sendJson: (res, status, data) => { res.status = status; res.body = data; },
    readBody: async () => state.body,
    requireAdmin: async () => (state.admin ? { ok: true } : { ok: false, status: 403, error: "admin_required" }),
    currentSession: async () => (state.loggedIn ? { user: { id: "u1", name: "Ama Test", email: "ama@test.dev" } } : null),
    activatePremium: async (userId, days, source) => { premiumCalls.push({ userId, days, source }); },
    publicOrigin: () => "https://site.test",
    log: () => {},
  });
  async function call(method, path, { body, rawBody, headers = {} } = {}) {
    state.body = body || {};
    const req = Readable.from(rawBody !== undefined ? [Buffer.from(rawBody)] : []);
    req.method = method;
    req.headers = headers;
    const res = { status: 0, body: null, headers: null, text: null, writeHead(code, h) { this.status = code; this.headers = h; }, end(content) { this.text = content; } };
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

test("mode manuel : commande, validation admin, licence créée une seule fois", async () => {
  const { call, db, premiumCalls } = setup();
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
  const second = await call("POST", "/api/admin/orders/mark-paid", { body: { orderId } });
  assert.equal(second.res.body.alreadyPaid, true);
  assert.equal(second.res.body.fulfilled, false);

  const licences = db.prepare("SELECT * FROM mt5_licenses").all();
  assert.equal(licences.length, 1);
  assert.equal(licences[0].status, "draft");
  assert.equal(licences[0].whatsapp, "+229 01 97 96 10 67");
  assert.equal(premiumCalls.length, 0);
});

test("premium : activé une seule fois par commande", async () => {
  const { call, premiumCalls } = setup();
  const { res } = await call("POST", "/api/payments/checkout", { body: { product: "premium_monthly" } });
  await call("POST", "/api/admin/orders/mark-paid", { body: { orderId: res.body.orderId } });
  await call("POST", "/api/admin/orders/mark-paid", { body: { orderId: res.body.orderId } });
  assert.deepEqual(premiumCalls, [{ userId: "u1", days: 30, source: "payment" }]);
});

test("admin : routes protégées", async () => {
  const { call, state } = setup();
  state.admin = false;
  assert.equal((await call("GET", "/api/admin/orders")).res.status, 403);
  assert.equal((await call("GET", "/api/admin/mt5-licenses")).res.status, 403);
  assert.equal((await call("POST", "/api/admin/orders/mark-paid", { body: { orderId: "x" } })).res.status, 403);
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
  const hook = signedWebhook({ reference: order.id, status: "paid", amount: order.amount, currency: "XOF", product: "smc_license", id: "tx_1" });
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

test("webhook : une transaction rejouée sur une autre commande ne livre pas de seconde licence", async () => {
  const ctx = setup(HTTP_ENV);
  const firstOrder = await orderForHttp(ctx);
  const secondOrder = await orderForHttp(ctx);
  const first = signedWebhook({ reference: firstOrder.id, status: "paid", amount: firstOrder.amount, currency: "XOF", id: "tx_replay" });
  assert.equal((await ctx.call("POST", "/api/payments/webhook", first)).res.status, 200);
  const replay = signedWebhook({ reference: secondOrder.id, status: "paid", amount: secondOrder.amount, currency: "XOF", id: "tx_replay" });
  assert.equal((await ctx.call("POST", "/api/payments/webhook", replay)).res.status, 409);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(secondOrder.id).status, "pending");
});

test("webhook : statut non payé ignoré, montant différent mis en vérification", async () => {
  const ctx = setup(HTTP_ENV);
  const order = await orderForHttp(ctx);
  const pending = await ctx.call("POST", "/api/payments/webhook", signedWebhook({ reference: order.id, status: "pending" }));
  assert.equal(pending.res.body.ignored, true);
  const wrong = await ctx.call("POST", "/api/payments/webhook", signedWebhook({ reference: order.id, status: "paid", amount: 1, currency: "XOF", id: "tx_wrong_amount" }));
  assert.equal(wrong.res.body.review, true);
  assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(order.id).status, "review");
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 0);
  // L'admin peut encore valider après vérification manuelle.
  const forced = await ctx.call("POST", "/api/admin/orders/mark-paid", { body: { orderId: order.id } });
  assert.equal(forced.res.status, 200);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);
});

test("webhook : montant ou devise manquants ou incorrects placent la commande en vérification", async () => {
  for (const payload of [
    { status: "paid", currency: "XOF", id: "tx_no_amount" },
    { status: "paid", amount: 19900, id: "tx_no_currency" },
    { status: "paid", amount: 19900, currency: "EUR", id: "tx_wrong_currency" },
  ]) {
    const ctx = setup(HTTP_ENV);
    const order = await orderForHttp(ctx);
    const result = await ctx.call("POST", "/api/payments/webhook", signedWebhook({ reference: order.id, ...payload }));
    assert.equal(result.res.body.review, true);
    assert.equal(ctx.db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(order.id).status, "review");
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 0);
  }
});

test("webhook : produit incompatible avec la commande n'accorde rien", async () => {
  const ctx = setup(HTTP_ENV);
  const order = await orderForHttp(ctx);
  const result = await ctx.call("POST", "/api/payments/webhook", signedWebhook({ reference: order.id, status: "paid", amount: order.amount, currency: "XOF", product: "premium_monthly", id: "tx_wrong_product" }));
  assert.equal(result.res.body.review, true);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 0);
  assert.equal(ctx.premiumCalls.length, 0);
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
  const raw = JSON.stringify({ status: "success", metadata: { ref: orderId }, amount: 19900, currency: "XOF", transaction_id: "tx_ikeepay_1" });
  assert.equal((await call("POST", "/api/payments/webhook", { rawBody: raw })).res.status, 401);
  assert.equal((await call("POST", "/api/payments/webhook?k=faux", { rawBody: raw })).res.status, 401);
  assert.equal((await call("POST", "/api/payments/webhook?k=tok", { rawBody: raw })).res.status, 200);
  await call("POST", "/api/payments/webhook?k=tok", { rawBody: raw });
  assert.equal(db.prepare("SELECT status FROM payment_orders WHERE id = ?").get(orderId).status, "paid");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mt5_licenses").get().n, 1);
});
