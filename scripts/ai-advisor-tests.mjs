import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createAiAdvisorRoutes, parseAdvisorReply, resolveAiConfig, AI_SCHEMA_STATEMENTS } from "../admin/ai-advisor.mjs";

test("config : désactivée sans clé, groq et openrouter préréglés", () => {
  assert.equal(resolveAiConfig({}).enabled, false);
  assert.equal(resolveAiConfig({ AI_PROVIDER: "groq" }).enabled, false);
  const groq = resolveAiConfig({ AI_PROVIDER: "groq", AI_API_KEY: "k" });
  assert.equal(groq.enabled, true);
  assert.match(groq.base, /^https:\/\/api\.groq\.com/);
  assert.equal(resolveAiConfig({ AI_PROVIDER: "openrouter", AI_API_KEY: "k" }).enabled, true);
  assert.equal(resolveAiConfig({ AI_PROVIDER: "custom", AI_API_KEY: "k", AI_API_BASE_URL: "http://x", AI_MODEL: "m" }).enabled, false);
});

test("réponse IA : JSON valide borné, promo vérifiée contre le catalogue", () => {
  const reply = 'Voici : {"answer":"Ok","proposals":[' +
    '{"kind":"promo","title":"Offre","reason":"r","promo":{"mode":"code","type":"percent","value":15,"code":"noel 26!","productId":"smc_license","durationDays":999,"maxUses":5000,"banner":"b"}},' +
    '{"kind":"promo","title":"Mauvaise","promo":{"mode":"code","type":"percent","value":90,"code":"X1","productId":"smc_license"}},' +
    '{"kind":"promo","title":"Produit inconnu","promo":{"mode":"code","type":"percent","value":10,"code":"AB","productId":"nope"}},' +
    '{"kind":"hack","title":"Texte","copy":"<script>"},{"title":""}]}';
  const out = parseAdvisorReply(reply, ["smc_license"]);
  assert.equal(out.answer, "Ok");
  assert.equal(out.proposals.length, 4);
  assert.deepEqual(out.proposals[0].promo, { mode: "code", type: "percent", value: 15, code: "NOEL26", productId: "smc_license", durationDays: 60, maxUses: 1000, banner: "b" });
  assert.equal(out.proposals[1].promo, undefined);
  assert.equal(out.proposals[2].promo, undefined);
  assert.equal(out.proposals[3].kind, "action");
  assert.deepEqual(parseAdvisorReply("texte libre", []).proposals, []);
});

function setup(env, adminOk = true) {
  const db = new DatabaseSync(":memory:");
  AI_SCHEMA_STATEMENTS.forEach((sql) => db.exec(sql));
  db.exec("CREATE TABLE users (id text, email text, name text, plan text, premium_until text, created_at text)");
  db.exec("CREATE TABLE catalog_products (id text, label text, kind text, amount real, currency text, active integer, sort integer)");
  db.exec("INSERT INTO catalog_products VALUES ('smc_license','Licence','mt5_license',19900,'XOF',1,0)");
  db.exec("INSERT INTO users VALUES ('u1','secret.person@mail.com','Personne Privée','free',NULL,'" + new Date().toISOString() + "')");
  const audit = [];
  const routes = createAiAdvisorRoutes({
    env,
    sqlRun: async (s, p = []) => db.prepare(s).run(...p),
    sqlGet: async (s, p = []) => db.prepare(s).get(...p) || null,
    sqlAll: async (s, p = []) => db.prepare(s).all(...p),
    ensureTables: async () => {},
    readBody: async (req) => req.body,
    sendJson: (res, status, body) => { res.status = status; res.body = body; },
    requireAdmin: async () => (adminOk ? { ok: true, user: { email: "admin@x.test" } } : { ok: false, status: 401, error: "admin_auth_required" }),
    logAdminAction: async (...args) => audit.push(args[2]),
  });
  const call = async (method, path, body) => {
    const res = {}; const handled = await routes.handle({ method, body, headers: {} }, res, new URL("http://x" + path));
    return { handled, res };
  };
  return { call, audit };
}
const ENV = { AI_PROVIDER: "groq", AI_API_KEY: "secret-key", AI_DAILY_LIMIT: "3" };

test("routes : 401 sans admin, 503 si désactivé, validation du message", async () => {
  assert.equal((await setup(ENV, false).call("POST", "/api/admin/v2/ai/ask", { message: "bonjour" })).res.status, 401);
  assert.equal((await setup({}).call("POST", "/api/admin/v2/ai/ask", { message: "bonjour" })).res.status, 503);
  const s = setup(ENV);
  assert.equal((await s.call("POST", "/api/admin/v2/ai/ask", { message: "a" })).res.status, 400);
  assert.equal((await s.call("GET", "/api/admin/v2/ai/ask")).res.status, 405);
  assert.equal((await s.call("GET", "/autre")).handled, false);
  const status = await s.call("GET", "/api/admin/v2/ai/status");
  assert.equal(status.res.body.enabled, true);
  assert.equal(JSON.stringify(status.res.body).includes("secret-key"), false);
});

test("ask : contexte sans donnée personnelle, propositions renvoyées, plafond quotidien", async () => {
  const original = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"answer":"Salut","proposals":[{"kind":"marketing","title":"Message","copy":"Texte"}]}' } }] }), { status: 200 });
  };
  try {
    const s = setup(ENV);
    const ok = await s.call("POST", "/api/admin/v2/ai/ask", { message: "Idées de promos ?", history: [{ role: "system", content: "pirate" }, { role: "user", content: "avant" }] });
    assert.equal(ok.res.status, 200);
    assert.equal(ok.res.body.answer, "Salut");
    assert.equal(ok.res.body.proposals[0].kind, "marketing");
    assert.match(sent.url, /groq\.com\/openai\/v1\/chat\/completions$/);
    assert.equal(sent.init.headers.Authorization, "Bearer secret-key");
    const prompt = JSON.stringify(sent.body.messages);
    assert.equal(prompt.includes("secret.person@mail.com"), false);
    assert.equal(prompt.includes("Personne Privée"), false);
    assert.equal(prompt.includes("secret-key"), false);
    assert.equal(sent.body.messages.some((m) => m.content === "pirate"), false);
    assert.match(prompt, /smc_license/);
    assert.ok(s.audit.includes("ai_advisor_ask"));
    await s.call("POST", "/api/admin/v2/ai/ask", { message: "deux" });
    await s.call("POST", "/api/admin/v2/ai/ask", { message: "trois" });
    const over = await s.call("POST", "/api/admin/v2/ai/ask", { message: "quatre" });
    assert.equal(over.res.status, 429);
    assert.equal(over.res.body.error, "daily_limit");
  } finally { globalThis.fetch = original; }
});

test("ask : erreur du service IA = message clair sans secret", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response("{}", { status: 401 });
  try {
    const r = await setup(ENV).call("POST", "/api/admin/v2/ai/ask", { message: "bonjour ici" });
    assert.equal(r.res.status, 502);
    assert.match(r.res.body.message, /AI_API_KEY/);
    assert.equal(JSON.stringify(r.res.body).includes("secret-key"), false);
  } finally { globalThis.fetch = original; }
});
