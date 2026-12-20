import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import {
  createSiteManagementRoutes,
  inspectImage,
  readImageBody,
  SITE_MANAGEMENT_SCHEMA_STATEMENTS,
  validateThemeInput,
} from "../admin/site-management.mjs";
import { homepagePerformancePayload, publicStatsMinimum } from "../public-performance.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/f4sAAAAASUVORK5CYII=", "base64");
const VALID_VARS = { "--background": "#0b1020", "--card": "#121a30", "--foreground": "#eef1f8", "--muted-foreground": "#9aa5c0", "--primary": "#6c8cff", "--border": "#26304d", "--radius": 14, "--font-sans": "system" };

function setup() {
  const db = new DatabaseSync(":memory:");
  SITE_MANAGEMENT_SCHEMA_STATEMENTS.forEach((sql) => db.exec(sql));
  const state = { auth: "ok", body: {}, audit: [] };
  const routes = createSiteManagementRoutes({
    sqlRun: async (sql, params = []) => db.prepare(sql).run(...params),
    sqlGet: async (sql, params = []) => db.prepare(sql).get(...params) || null,
    sqlAll: async (sql, params = []) => db.prepare(sql).all(...params),
    ensureTables: async () => {},
    withTransaction: async (work) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const value = await work({
          run: async (sql, params = []) => db.prepare(sql).run(...params),
          get: async (sql, params = []) => db.prepare(sql).get(...params) || null,
          all: async (sql, params = []) => db.prepare(sql).all(...params),
        });
        db.exec("COMMIT");
        return value;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    },
    requireAdmin: async () => state.auth === "ok" ? { ok: true, user: { id: "admin1", email: "admin@test.dev" } } : { ok: false, status: state.auth === "forbidden" ? 403 : 401, error: state.auth === "forbidden" ? "permission_denied" : "admin_auth_required" },
    readBody: async () => state.body,
    sendJson: (res, status, body) => { res.status = status; res.body = body; },
    logAdminAction: async (...args) => state.audit.push(args),
  });
  async function call(method, path, { body = {}, raw = null, headers = {} } = {}) {
    state.body = body;
    const req = Readable.from(raw === null ? [] : [raw]);
    req.method = method;
    req.headers = headers;
    const res = { status: 0, body: null, text: null, headers: {}, req, setHeader(k, v) { this.headers[k] = v; }, writeHead(code) { this.status = code; }, end(value) { this.text = value; } };
    const handled = await routes.handle(req, res, new URL(path, "https://site.test"));
    return { handled, req, res };
  }
  return { db, state, call };
}

test("images : refuse les SVG, les contenus déguisés et les flux de plus de 3 Mo", async () => {
  assert.equal(inspectImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>", "utf8"), "image/svg+xml"), null);
  assert.equal(inspectImage(Buffer.from("<html>image</html>"), "image/png"), null);
  const req = Readable.from([Buffer.alloc(3 * 1024 * 1024), Buffer.from([1])]);
  req.headers = {};
  await assert.rejects(readImageBody(req), (error) => error.statusCode === 413);
});

test("médias : 401, 403, upload PNG, lecture publique, slot, mise à jour et suppression protégée", async () => {
  const ctx = setup();
  const protectedRoutes = [["GET", "/api/admin/v2/media"], ["POST", "/api/admin/v2/media"], ["POST", "/api/admin/v2/media/update"], ["POST", "/api/admin/v2/media/delete"], ["POST", "/api/admin/v2/media/slot"]];
  ctx.state.auth = "none";
  for (const [method, path] of protectedRoutes) assert.equal((await ctx.call(method, path, { raw: PNG, headers: { "content-type": "image/png", "x-filename": "logo.png" } })).res.status, 401, `${method} ${path}`);
  ctx.state.auth = "forbidden";
  for (const [method, path] of protectedRoutes) assert.equal((await ctx.call(method, path, { raw: PNG, headers: { "content-type": "image/png", "x-filename": "logo.png" } })).res.status, 403, `${method} ${path}`);
  ctx.state.auth = "ok";
  assert.equal((await ctx.call("POST", "/api/admin/v2/media", { raw: PNG, headers: { "content-type": "image/svg+xml", "x-filename": "x.svg" } })).res.status, 415);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media", { raw: Buffer.from("<html>fake</html>"), headers: { "content-type": "image/png", "x-filename": "fake.png" } })).res.status, 400);
  const upload = await ctx.call("POST", "/api/admin/v2/media", { raw: PNG, headers: { "content-type": "image/png", "x-filename": "..%2Flogo.png" } });
  assert.equal(upload.res.status, 200);
  assert.equal(upload.res.body.asset.filename, ".._logo.png");
  assert.deepEqual([upload.res.body.asset.width, upload.res.body.asset.height], [1, 1]);
  const assetId = upload.res.body.asset.id;
  const publicImage = await ctx.call("GET", `/media/${assetId}`);
  assert.equal(publicImage.res.status, 200);
  assert.equal(publicImage.res.headers["Content-Type"], "image/png");
  assert.equal(publicImage.res.headers["X-Content-Type-Options"], "nosniff");
  assert.match(publicImage.res.headers["Cache-Control"], /31536000/);
  assert.equal((await ctx.call("GET", "/api/site-images")).res.body.slots["share.og"], undefined);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media/slot", { body: { key: "unknown", mediaId: assetId } })).res.status, 400);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media/slot", { body: { key: "share.og", mediaId: assetId } })).res.status, 200);
  assert.equal((await ctx.call("GET", "/api/site-images")).res.body.slots["share.og"], `/media/${assetId}`);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media/delete", { body: { id: assetId } })).res.status, 409);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media/update", { body: { id: assetId, alt: "a".repeat(201) } })).res.status, 400);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media/update", { body: { id: assetId, alt: "Logo principal" } })).res.status, 200);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media/slot", { body: { key: "share.og", mediaId: null } })).res.status, 200);
  assert.equal((await ctx.call("POST", "/api/admin/v2/media/delete", { body: { id: assetId } })).res.status, 200);
  assert.ok(ctx.state.audit.some((args) => args[2] === "media_slot_updated"));
});

test("thèmes : schéma réel, contraste refusé, intégré immuable, activation, CSS et suppression", async () => {
  const ctx = setup();
  const protectedRoutes = [["GET", "/api/admin/v2/themes"], ["POST", "/api/admin/v2/themes/save"], ["POST", "/api/admin/v2/themes/activate"], ["POST", "/api/admin/v2/themes/delete"]];
  ctx.state.auth = "none";
  for (const [method, path] of protectedRoutes) assert.equal((await ctx.call(method, path)).res.status, 401, `${method} ${path}`);
  ctx.state.auth = "forbidden";
  for (const [method, path] of protectedRoutes) assert.equal((await ctx.call(method, path)).res.status, 403, `${method} ${path}`);
  ctx.state.auth = "ok";
  const initial = await ctx.call("GET", "/api/admin/v2/themes");
  assert.equal(initial.res.status, 200);
  assert.ok(initial.res.body.schema.some((item) => item.key === "--background"));
  assert.equal(initial.res.body.themes.find((item) => item.id === "classic").active, true);
  assert.equal((await ctx.call("GET", "/theme.css")).res.text, "", "Classique adds no overrides to the existing CSS");
  assert.equal((await ctx.call("POST", "/api/admin/v2/themes/save", { body: { id: "classic", name: "Hack", vars: VALID_VARS } })).res.status, 409);
  assert.equal(validateThemeInput({ name: "Faible", vars: { ...VALID_VARS, "--background": "#ffffff", "--foreground": "#eeeeee" } }).ok, false);
  assert.equal((await ctx.call("POST", "/api/admin/v2/themes/save", { body: { name: "<script>", vars: VALID_VARS } })).res.status, 400);
  const save = await ctx.call("POST", "/api/admin/v2/themes/save", { body: { name: "Test nuit", vars: VALID_VARS } });
  assert.equal(save.res.status, 200);
  const themeId = save.res.body.theme.id;
  assert.equal((await ctx.call("POST", "/api/admin/v2/themes/activate", { body: { id: themeId } })).res.status, 200);
  const css = await ctx.call("GET", "/theme.css");
  assert.match(css.res.text, /--background:#0b1020/);
  const unchanged = await ctx.call("GET", "/theme.css", { headers: { "if-none-match": css.res.headers.ETag } });
  assert.equal(unchanged.res.status, 304);
  assert.equal((await ctx.call("POST", "/api/admin/v2/themes/delete", { body: { id: themeId } })).res.status, 409);
  assert.equal((await ctx.call("POST", "/api/admin/v2/themes/activate", { body: { id: "classic" } })).res.status, 200);
  assert.equal((await ctx.call("POST", "/api/admin/v2/themes/delete", { body: { id: themeId } })).res.status, 200);
  assert.ok(ctx.state.audit.some((args) => args[2] === "theme_activated"));
});

test("avis : API publique expose seulement les textes consentis et publiés, les routes admin sont protégées et auditées", async () => {
  const ctx = setup();
  const adminRoutes = [
    ["GET", "/api/admin/v2/testimonials"],
    ["POST", "/api/admin/v2/testimonials/save"],
    ["POST", "/api/admin/v2/testimonials/publish"],
    ["POST", "/api/admin/v2/testimonials/delete"],
  ];
  ctx.state.auth = "none";
  for (const [method, path] of adminRoutes) assert.equal((await ctx.call(method, path)).res.status, 401, `${method} ${path}`);
  ctx.state.auth = "forbidden";
  for (const [method, path] of adminRoutes) assert.equal((await ctx.call(method, path)).res.status, 403, `${method} ${path}`);
  ctx.state.auth = "ok";

  const refused = await ctx.call("POST", "/api/admin/v2/testimonials/save", { body: { name: "A", detail: "", text: "Avis sans autorisation", consent: false, published: true } });
  assert.equal(refused.res.status, 400);
  assert.equal(refused.res.body.error, "consent_required");
  const unpublishedNoConsent = await ctx.call("POST", "/api/admin/v2/testimonials/save", { body: { name: "Membre privé", detail: "", text: "Ne doit pas sortir", consent: false, published: false } });
  assert.equal(unpublishedNoConsent.res.status, 200);
  const unpublished = await ctx.call("POST", "/api/admin/v2/testimonials/save", { body: { name: "Membre A", detail: "Trader", text: "Avis publié après contrôle", consent: true, published: false } });
  assert.equal(unpublished.res.status, 200);
  const id = unpublished.res.body.testimonial.id;
  assert.equal((await ctx.call("POST", "/api/admin/v2/testimonials/publish", { body: { id, published: true } })).res.status, 200);
  const published = await ctx.call("POST", "/api/admin/v2/testimonials/save", { body: { name: "Membre B", detail: "Compte Premium", text: "Mon avis publié avec accord.", consent: true, published: true } });
  assert.equal(published.res.status, 200);
  const publicResponse = await ctx.call("GET", "/api/testimonials");
  assert.equal(publicResponse.res.status, 200);
  assert.match(publicResponse.res.headers["Cache-Control"], /max-age=60/);
  assert.deepEqual(publicResponse.res.body.testimonials, [
    { name: "Membre B", detail: "Compte Premium", text: "Mon avis publié avec accord." },
    { name: "Membre A", detail: "Trader", text: "Avis publié après contrôle" },
  ]);
  for (const item of publicResponse.res.body.testimonials) assert.deepEqual(Object.keys(item).sort(), ["detail", "name", "text"]);
  assert.equal((await ctx.call("GET", "/api/admin/v2/testimonials")).res.body.testimonials.length, 3);
  assert.equal((await ctx.call("POST", "/api/admin/v2/testimonials/delete", { body: { id } })).res.status, 200);
  assert.ok(ctx.state.audit.some((args) => args[2] === "testimonial_published"));
  assert.ok(ctx.state.audit.some((args) => args[2] === "testimonial_deleted"));
});

test("statistiques d'accueil : aucune valeur publique avant le seuil configurable", () => {
  const privatePayload = { precision: 72, precisionLabel: "72%", closedAnalyses: 29, totalAnalyses: 44, recent: [{ result: "win" }], membersLabel: "91" };
  assert.equal(publicStatsMinimum(undefined), 30);
  assert.equal(publicStatsMinimum("44"), 44);
  assert.equal(publicStatsMinimum("0"), 30);
  assert.deepEqual(homepagePerformancePayload(privatePayload, 30), { ok: true, publicStatsPublished: false, minimumSample: 30 });
  const published = homepagePerformancePayload({ ...privatePayload, closedAnalyses: 30 }, 30);
  assert.equal(published.publicStatsPublished, true);
  assert.equal(published.closedAnalyses, 30);
  assert.equal(published.membersLabel, undefined);
  assert.deepEqual(published.recent, [{ result: "win" }]);
});
