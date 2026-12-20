import { createHash, randomBytes } from "node:crypto";
import { basename, extname } from "node:path";

export const SITE_MANAGEMENT_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS site_content_history (id text PRIMARY KEY, key text NOT NULL, value text NOT NULL, at text NOT NULL, by text)`,
  `CREATE INDEX IF NOT EXISTS idx_site_content_history_key_at ON site_content_history(key, at)`,
  `CREATE TABLE IF NOT EXISTS media_assets (id text PRIMARY KEY, filename text NOT NULL, mime text NOT NULL, size integer NOT NULL, width integer NOT NULL, height integer NOT NULL, alt text NOT NULL DEFAULT '', data bytea NOT NULL, created_by text, created_at text NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_media_assets_created ON media_assets(created_at)`,
  `CREATE TABLE IF NOT EXISTS site_image_choices (key text PRIMARY KEY, media_id text, updated_at text NOT NULL, updated_by text)`,
  `CREATE TABLE IF NOT EXISTS site_themes (id text PRIMARY KEY, name text NOT NULL, vars text NOT NULL, builtin integer NOT NULL DEFAULT 0, active integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_site_themes_active ON site_themes(active)`,
  `CREATE TABLE IF NOT EXISTS testimonials (id text PRIMARY KEY, name text NOT NULL, detail text NOT NULL DEFAULT '', text text NOT NULL, consent integer NOT NULL DEFAULT 0, published integer NOT NULL DEFAULT 0, created_at text NOT NULL, updated_at text NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_testimonials_public ON testimonials(published, consent, created_at)`,
];

export const SITE_IMAGE_SLOTS = Object.freeze([
  { key: "home.hero", label: "Image d'accueil", page: "index.html", recommended: "1600×900" },
  { key: "brand.logo", label: "Logo", page: "toutes les pages", recommended: "512×512" },
  { key: "share.og", label: "Image de partage (réseaux sociaux)", page: "toutes les pages", recommended: "1200×630" },
  { key: "brand.favicon", label: "Favicon", page: "toutes les pages", recommended: "64×64" },
  { key: "smc.banner", label: "Bannière indicateur SMC", page: "indicateur-smc.html", recommended: "1280×720" },
]);

const THEME_SCHEMA = [
  { key: "--background", label: "Fond de page", type: "color", role: "bg" },
  { key: "--card", label: "Cartes et blocs", type: "color", role: "surface" },
  { key: "--foreground", label: "Texte", type: "color", role: "text" },
  { key: "--muted-foreground", label: "Texte secondaire", type: "color", role: "muted" },
  { key: "--primary", label: "Couleur d'accent", type: "color", role: "accent" },
  { key: "--border", label: "Bordures", type: "color", role: "border" },
  { key: "--radius", label: "Arrondi des angles", type: "range", min: 0, max: 28, unit: "px", role: "radius" },
  { key: "--font-sans", label: "Police", type: "select", role: "font", options: [["system", "Moderne (système)"], ["serif", "Élégante (serif)"], ["mono", "Technique (mono)"]] },
];

const BUILTIN_THEMES = [
  { id: "classic", name: "Classique", vars: { "--background": "#0d0d0d", "--card": "#191816", "--foreground": "#f5f3f0", "--muted-foreground": "#a8a49d", "--primary": "#e6b357", "--border": "#33312c", "--radius": 8, "--font-sans": "system" } },
  { id: "gold", name: "Nuit dorée", vars: { "--background": "#0a0907", "--card": "#181510", "--foreground": "#f3ede0", "--muted-foreground": "#a39a84", "--primary": "#d8b765", "--border": "#2e2819", "--radius": 10, "--font-sans": "serif" } },
  { id: "light", name: "Clair professionnel", vars: { "--background": "#f7f8fb", "--card": "#ffffff", "--foreground": "#121826", "--muted-foreground": "#566079", "--primary": "#2459d6", "--border": "#dde2ee", "--radius": 12, "--font-sans": "system" } },
];
const FONT_VALUES = { system: "system-ui, sans-serif", serif: "Georgia, serif", mono: "ui-monospace, Consolas, monospace" };
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const nowIso = () => new Date().toISOString();
const id = (prefix) => `${prefix}_${randomBytes(8).toString("hex")}`;
const bool = (v) => Boolean(Number(v));
const toTheme = (row) => ({ id: row.id, name: row.name, builtin: bool(row.builtin), active: bool(row.active), vars: parseObject(row.vars) });
function parseObject(value) { try { const parsed = JSON.parse(value || "{}"); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; } }

function luminance(hex) {
  const rgb = hex.slice(1).match(/.{2}/g).map((part) => parseInt(part, 16) / 255).map((x) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a, b) { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }

export function validateThemeInput(body) {
  const errors = {};
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 40 || /[<>]/.test(name)) errors.name = "invalid_name";
  const vars = body?.vars;
  if (!vars || typeof vars !== "object" || Array.isArray(vars) || Object.keys(vars).length !== THEME_SCHEMA.length || THEME_SCHEMA.some((s) => !Object.hasOwn(vars, s.key))) errors.vars = "invalid_vars";
  if (!errors.vars) {
    for (const schema of THEME_SCHEMA) {
      const value = vars[schema.key];
      if (["--background", "--card", "--foreground", "--muted-foreground", "--primary", "--border"].includes(schema.key) && (typeof value !== "string" || !/^#[0-9a-f]{6}$/i.test(value))) errors[schema.key] = "invalid_color";
      if (schema.key === "--radius" && (!Number.isInteger(value) || value < 0 || value > 28)) errors[schema.key] = "invalid_radius";
      if (schema.key === "--font-sans" && !Object.hasOwn(FONT_VALUES, value)) errors[schema.key] = "invalid_font";
    }
    if (!errors["--foreground"] && !errors["--background"] && contrast(vars["--foreground"], vars["--background"]) < 3) errors.contrast = "insufficient_text_contrast";
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { name, vars: Object.fromEntries(THEME_SCHEMA.map((s) => [s.key, vars[s.key]])) } };
}

export function inspectImage(buffer, declaredMime) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_IMAGE_BYTES) return null;
  const b = buffer;
  let mime = "", width = 0, height = 0;
  if (b.length >= 45 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && b.readUInt32BE(8) === 13 && b.toString("ascii", 12, 16) === "IHDR" && b.toString("ascii", b.length - 8, b.length - 4) === "IEND" && b.readUInt32BE(b.length - 12) === 0) {
    mime = "image/png"; width = b.readUInt32BE(16); height = b.readUInt32BE(20);
  } else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    mime = "image/jpeg";
    let offset = 2;
    while (offset + 4 <= b.length) {
      if (b[offset] !== 0xff) { offset += 1; continue; }
      const marker = b[offset + 1]; offset += 2;
      if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > b.length) break;
      const size = b.readUInt16BE(offset);
      if (size < 2 || offset + size > b.length) break;
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker) && size >= 7) {
        height = b.readUInt16BE(offset + 3); width = b.readUInt16BE(offset + 5); break;
      }
      offset += size;
    }
    if (b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9 || b.indexOf(Buffer.from([0xff, 0xda])) < 0) return null;
  } else if (b.length >= 30 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
    if (b.readUInt32LE(4) + 8 > b.length) return null;
    mime = "image/webp";
    const kind = b.toString("ascii", 12, 16);
    if (kind === "VP8X") { width = 1 + b.readUIntLE(24, 3); height = 1 + b.readUIntLE(27, 3); }
    else if (kind === "VP8L" && b[20] === 0x2f && b.length >= 25) { width = 1 + (((b[22] & 0x3f) << 8) | b[21]); height = 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)); }
    else if (kind === "VP8 " && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) { width = b.readUInt16LE(26) & 0x3fff; height = b.readUInt16LE(28) & 0x3fff; }
  } else if (b.length >= 16 && b.toString("ascii", 4, 8) === "ftyp" && /(?:avif|avis)/.test(b.toString("ascii", 8, Math.min(b.length, 64)))) {
    mime = "image/avif";
    for (let i = 4; i + 16 <= b.length; i += 1) if (b.toString("ascii", i, i + 4) === "ispe") { width = b.readUInt32BE(i + 8); height = b.readUInt32BE(i + 12); break; }
  }
  if (mime !== String(declaredMime || "").toLowerCase() || width < 1 || height < 1 || width > 20000 || height > 20000 || width * height > 40_000_000) return null;
  return { mime, width, height };
}

export async function readImageBody(req, limit = MAX_IMAGE_BYTES) {
  const declaredLength = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > limit) { const e = new Error("payload_too_large"); e.statusCode = 413; throw e; }
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) { const e = new Error("payload_too_large"); e.statusCode = 413; throw e; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function cleanFilename(raw, mime) {
  let decoded = String(raw || "image");
  try { decoded = decodeURIComponent(decoded); } catch { return null; }
  const file = basename(decoded.replace(/[\\/]/g, "_")).normalize("NFKC").replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120);
  const ext = { "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/avif": ".avif" }[mime];
  const stem = file.replace(/\.[^.]*$/, "").slice(0, 120 - ext.length) || "image";
  return stem + ext;
}

export function createSiteManagementRoutes(deps) {
  const { sqlRun, sqlGet, sqlAll, sendJson } = deps;
  let seedPromise = null;
  let choicesCache = null;
  let choicesCacheUntil = 0;
  let themeCache = null;
  let themeCacheUntil = 0;
  async function ensureSeeds() {
    if (seedPromise) return seedPromise;
    seedPromise = (async () => {
      const existing = await sqlAll("SELECT id FROM site_themes");
      const stamp = nowIso();
      for (const theme of BUILTIN_THEMES) await sqlRun(`INSERT INTO site_themes (id,name,vars,builtin,active,created_at,updated_at) VALUES (?,?,?,1,?,?,?) ON CONFLICT (id) DO NOTHING`, [theme.id, theme.name, JSON.stringify(theme.vars), theme.id === "classic" && existing.length === 0 ? 1 : 0, stamp, stamp]);
      const active = await sqlGet("SELECT id FROM site_themes WHERE active=1 LIMIT 1");
      if (!active) await sqlRun("UPDATE site_themes SET active = CASE WHEN id = 'classic' THEN 1 ELSE 0 END");
    })();
    try { await seedPromise; } catch (error) { seedPromise = null; throw error; }
  }
  async function audit(req, admin, action, target, before, after) {
    await deps.logAdminAction?.(req, admin, action, target, { before: before ?? null, after: after ?? null });
  }
  async function getChoices() {
    await deps.ensureTables();
    if (choicesCache && Date.now() < choicesCacheUntil) return choicesCache;
    const rows = await sqlAll("SELECT key,media_id FROM site_image_choices WHERE media_id IS NOT NULL");
    choicesCache = Object.fromEntries(rows.map((row) => [row.key, `/media/${encodeURIComponent(row.media_id)}`]));
    choicesCacheUntil = Date.now() + 30_000;
    return choicesCache;
  }
  async function handleAdmin(req, res, method, path) {
    const admin = await deps.requireAdmin(req);
    if (!admin.ok) return sendJson(res, admin.status || 401, admin);
    if (path === "/api/admin/v2/testimonials" && method === "GET") {
      const rows = await sqlAll("SELECT id,name,detail,text,consent,published,created_at AS createdAt,updated_at AS updatedAt FROM testimonials ORDER BY created_at DESC,id");
      return sendJson(res, 200, { ok: true, testimonials: rows.map((row) => ({ ...row, consent: bool(row.consent), published: bool(row.published) })) });
    }
    if (path === "/api/admin/v2/testimonials/save" && method === "POST") {
      const body = await deps.readBody(req);
      const supplied = body?.id !== undefined && body.id !== null && body.id !== "";
      if (supplied && (typeof body.id !== "string" || !/^testi_[a-f0-9]{16}$/.test(body.id))) return sendJson(res, 400, { ok: false, error: "invalid_testimonial_id" });
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      const detail = typeof body?.detail === "string" ? body.detail.trim() : "";
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (!name || name.length > 80 || /[<>]/.test(name) || detail.length > 120 || /[<>]/.test(detail) || !text || text.length > 300 || typeof body?.consent !== "boolean" || typeof body?.published !== "boolean") {
        return sendJson(res, 400, { ok: false, error: "invalid_testimonial" });
      }
      if (body.published && !body.consent) return sendJson(res, 400, { ok: false, error: "consent_required" });
      const testimonialId = supplied ? body.id : id("testi");
      const before = supplied ? await sqlGet("SELECT id,name,detail,text,consent,published FROM testimonials WHERE id=?", [testimonialId]) : null;
      if (supplied && !before) return sendJson(res, 404, { ok: false, error: "testimonial_not_found" });
      const stamp = nowIso();
      await sqlRun(`INSERT INTO testimonials (id,name,detail,text,consent,published,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,detail=excluded.detail,text=excluded.text,consent=excluded.consent,published=excluded.published,updated_at=excluded.updated_at`,
      [testimonialId, name, detail, text, body.consent ? 1 : 0, body.published ? 1 : 0, before?.created_at || stamp, stamp]);
      const saved = await sqlGet("SELECT id,name,detail,text,consent,published,created_at AS createdAt,updated_at AS updatedAt FROM testimonials WHERE id=?", [testimonialId]);
      await audit(req, admin, supplied ? "testimonial_updated" : "testimonial_created", testimonialId, before, { ...saved, consent: bool(saved.consent), published: bool(saved.published) });
      return sendJson(res, 200, { ok: true, testimonial: { ...saved, consent: bool(saved.consent), published: bool(saved.published) } });
    }
    if (path === "/api/admin/v2/testimonials/publish" && method === "POST") {
      const body = await deps.readBody(req);
      if (typeof body?.id !== "string" || !/^testi_[a-f0-9]{16}$/.test(body.id) || typeof body?.published !== "boolean") return sendJson(res, 400, { ok: false, error: "invalid_testimonial_publication" });
      const before = await sqlGet("SELECT id,name,detail,text,consent,published FROM testimonials WHERE id=?", [body.id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "testimonial_not_found" });
      if (body.published && !bool(before.consent)) return sendJson(res, 400, { ok: false, error: "consent_required" });
      await sqlRun("UPDATE testimonials SET published=?,updated_at=? WHERE id=?", [body.published ? 1 : 0, nowIso(), body.id]);
      const after = { ...before, published: body.published ? 1 : 0 };
      await audit(req, admin, body.published ? "testimonial_published" : "testimonial_unpublished", body.id, before, after);
      return sendJson(res, 200, { ok: true, published: body.published });
    }
    if (path === "/api/admin/v2/testimonials/delete" && method === "POST") {
      const body = await deps.readBody(req);
      if (typeof body?.id !== "string" || !/^testi_[a-f0-9]{16}$/.test(body.id)) return sendJson(res, 400, { ok: false, error: "invalid_testimonial_id" });
      const before = await sqlGet("SELECT id,name,detail,text,consent,published FROM testimonials WHERE id=?", [body.id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "testimonial_not_found" });
      await sqlRun("DELETE FROM testimonials WHERE id=?", [body.id]);
      await audit(req, admin, "testimonial_deleted", body.id, before, null);
      return sendJson(res, 200, { ok: true });
    }
    if (path === "/api/admin/v2/media" && method === "GET") {
      const assets = await sqlAll("SELECT id,filename,mime,size,width,height,alt,created_at AS createdAt FROM media_assets ORDER BY created_at DESC");
      const choices = await sqlAll("SELECT key,media_id FROM site_image_choices");
      const byKey = Object.fromEntries(choices.map((row) => [row.key, row.media_id]));
      return sendJson(res, 200, { assets: assets.map((a) => ({ ...a, url: `/media/${encodeURIComponent(a.id)}` })), slots: SITE_IMAGE_SLOTS.map((s) => ({ ...s, mediaId: byKey[s.key] || null })) });
    }
    if (path === "/api/admin/v2/media" && method === "POST") {
      const mime = String(req.headers?.["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
      if (!["image/png", "image/jpeg", "image/webp", "image/avif"].includes(mime)) return sendJson(res, 415, { ok: false, error: "unsupported_image_type" });
      const data = await readImageBody(req);
      const image = inspectImage(data, mime);
      if (!image) return sendJson(res, 400, { ok: false, error: "invalid_image_data" });
      const filename = cleanFilename(req.headers?.["x-filename"], mime);
      if (!filename) return sendJson(res, 400, { ok: false, error: "invalid_filename" });
      const assetId = id("med"); const at = nowIso();
      await sqlRun("INSERT INTO media_assets (id,filename,mime,size,width,height,alt,data,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)", [assetId, filename, mime, data.length, image.width, image.height, "", data, admin.user?.email || admin.user?.id || "token", at]);
      const asset = { id: assetId, filename, mime, size: data.length, width: image.width, height: image.height, alt: "", url: `/media/${encodeURIComponent(assetId)}` };
      await audit(req, admin, "media_created", assetId, null, { ...asset, createdAt: at });
      return sendJson(res, 200, { ok: true, asset });
    }
    if (path === "/api/admin/v2/media/update" && method === "POST") {
      const body = await deps.readBody(req); const alt = typeof body?.alt === "string" ? body.alt.trim() : "";
      if (typeof body?.id !== "string" || !/^med_[a-f0-9]{16}$/.test(body.id) || alt.length > 200) return sendJson(res, 400, { ok: false, error: "invalid_media_update" });
      const before = await sqlGet("SELECT id,filename,alt FROM media_assets WHERE id=?", [body.id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "media_not_found" });
      await sqlRun("UPDATE media_assets SET alt=? WHERE id=?", [alt, body.id]);
      await audit(req, admin, "media_updated", body.id, before, { ...before, alt });
      return sendJson(res, 200, { ok: true });
    }
    if (path === "/api/admin/v2/media/delete" && method === "POST") {
      const body = await deps.readBody(req);
      if (typeof body?.id !== "string" || !/^med_[a-f0-9]{16}$/.test(body.id)) return sendJson(res, 400, { ok: false, error: "invalid_media_id" });
      const before = await sqlGet("SELECT id,filename,alt FROM media_assets WHERE id=?", [body.id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "media_not_found" });
      const use = await sqlGet("SELECT key FROM site_image_choices WHERE media_id=? LIMIT 1", [body.id]);
      if (use) return sendJson(res, 409, { ok: false, error: "media_in_use", message: "Cette image est encore affectée à un emplacement du site." });
      await sqlRun("DELETE FROM media_assets WHERE id=?", [body.id]);
      await audit(req, admin, "media_deleted", body.id, before, null);
      return sendJson(res, 200, { ok: true });
    }
    if (path === "/api/admin/v2/media/slot" && method === "POST") {
      const body = await deps.readBody(req);
      if (!SITE_IMAGE_SLOTS.some((s) => s.key === body?.key) || !(body.mediaId === null || typeof body.mediaId === "string")) return sendJson(res, 400, { ok: false, error: "invalid_image_slot" });
      if (body.mediaId !== null && !/^med_[a-f0-9]{16}$/.test(body.mediaId)) return sendJson(res, 400, { ok: false, error: "invalid_media_id" });
      const asset = body.mediaId ? await sqlGet("SELECT id FROM media_assets WHERE id=?", [body.mediaId]) : null;
      if (body.mediaId && !asset) return sendJson(res, 404, { ok: false, error: "media_not_found" });
      const old = await sqlGet("SELECT key,media_id AS mediaId FROM site_image_choices WHERE key=?", [body.key]);
      if (body.mediaId === null) await sqlRun("DELETE FROM site_image_choices WHERE key=?", [body.key]);
      else await sqlRun("INSERT INTO site_image_choices (key,media_id,updated_at,updated_by) VALUES (?,?,?,?) ON CONFLICT (key) DO UPDATE SET media_id=excluded.media_id,updated_at=excluded.updated_at,updated_by=excluded.updated_by", [body.key, body.mediaId, nowIso(), admin.user?.email || "token"]);
      choicesCache = null;
      await audit(req, admin, "media_slot_updated", body.key, old, body.mediaId ? { key: body.key, mediaId: body.mediaId } : null);
      return sendJson(res, 200, { ok: true });
    }
    if (path === "/api/admin/v2/themes" && method === "GET") {
      await ensureSeeds();
      const rows = await sqlAll("SELECT * FROM site_themes ORDER BY builtin DESC,created_at,id");
      return sendJson(res, 200, { themes: rows.map(toTheme), schema: THEME_SCHEMA });
    }
    if (path === "/api/admin/v2/themes/save" && method === "POST") {
      await ensureSeeds();
      const body = await deps.readBody(req); const validated = validateThemeInput(body);
      if (!validated.ok) return sendJson(res, 400, { ok: false, error: "invalid_theme", details: validated.errors });
      const supplied = body.id != null && body.id !== "";
      const themeId = supplied ? String(body.id) : id("theme");
      if (!/^(?:classic|gold|light|theme_[a-z0-9_-]{1,40})$/.test(themeId)) return sendJson(res, 400, { ok: false, error: "invalid_theme_id" });
      const beforeRow = await sqlGet("SELECT * FROM site_themes WHERE id=?", [themeId]);
      if (supplied && !beforeRow) return sendJson(res, 404, { ok: false, error: "theme_not_found" });
      if (beforeRow?.builtin) return sendJson(res, 409, { ok: false, error: "builtin_theme_read_only" });
      const stamp = nowIso();
      await sqlRun(`INSERT INTO site_themes (id,name,vars,builtin,active,created_at,updated_at) VALUES (?,?,?,0,0,?,?) ON CONFLICT (id) DO UPDATE SET name=excluded.name,vars=excluded.vars,updated_at=excluded.updated_at`, [themeId, validated.value.name, JSON.stringify(validated.value.vars), stamp, stamp]);
      themeCache = null;
      const saved = toTheme(await sqlGet("SELECT * FROM site_themes WHERE id=?", [themeId]));
      await audit(req, admin, "theme_saved", themeId, beforeRow ? toTheme(beforeRow) : null, saved);
      return sendJson(res, 200, { ok: true, theme: saved });
    }
    if (path === "/api/admin/v2/themes/activate" && method === "POST") {
      await ensureSeeds(); const body = await deps.readBody(req);
      if (typeof body?.id !== "string" || !/^(?:classic|gold|light|theme_[a-z0-9_-]{1,40})$/.test(body.id)) return sendJson(res, 400, { ok: false, error: "invalid_theme_id" });
      const after = await sqlGet("SELECT * FROM site_themes WHERE id=?", [body.id]);
      if (!after) return sendJson(res, 404, { ok: false, error: "theme_not_found" });
      const before = await sqlGet("SELECT * FROM site_themes WHERE active=1 LIMIT 1");
      await deps.withTransaction(async (tx) => {
        await tx.run("UPDATE site_themes SET active=0,updated_at=?", [nowIso()]);
        await tx.run("UPDATE site_themes SET active=1,updated_at=? WHERE id=?", [nowIso(), body.id]);
      });
      themeCache = null;
      await audit(req, admin, "theme_activated", body.id, before ? toTheme(before) : null, toTheme(after));
      return sendJson(res, 200, { ok: true });
    }
    if (path === "/api/admin/v2/themes/delete" && method === "POST") {
      await ensureSeeds();
      const body = await deps.readBody(req);
      if (typeof body?.id !== "string") return sendJson(res, 400, { ok: false, error: "invalid_theme_id" });
      const before = await sqlGet("SELECT * FROM site_themes WHERE id=?", [body.id]);
      if (!before) return sendJson(res, 404, { ok: false, error: "theme_not_found" });
      if (bool(before.builtin) || bool(before.active)) return sendJson(res, 409, { ok: false, error: "theme_cannot_be_deleted" });
      await sqlRun("DELETE FROM site_themes WHERE id=?", [body.id]);
      themeCache = null;
      await audit(req, admin, "theme_deleted", body.id, toTheme(before), null);
      return sendJson(res, 200, { ok: true });
    }
    return sendJson(res, 405, { ok: false, error: "method_not_allowed" });
  }

  async function publicMedia(res, assetId, req) {
    if (!/^med_[a-f0-9]{16}$/.test(assetId)) return sendJson(res, 404, { ok: false, error: "not_found" });
    const row = await sqlGet("SELECT mime,data,size FROM media_assets WHERE id=?", [assetId]);
    if (!row) return sendJson(res, 404, { ok: false, error: "not_found" });
    const data = Buffer.from(row.data); const etag = `"${createHash("sha256").update(data).digest("hex")}"`;
    res.setHeader("Content-Type", row.mime); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Cache-Control", "public, max-age=31536000, immutable"); res.setHeader("ETag", etag);
    if (req?.headers?.["if-none-match"] === etag) { res.writeHead(304); return res.end(); }
    res.writeHead(200); res.end(data);
  }

  async function publicImages(res) {
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=60");
    return sendJson(res, 200, { slots: await getChoices() });
  }

  async function themeCss(res, req = res.req) {
    await ensureSeeds();
    if (!themeCache || Date.now() >= themeCacheUntil) {
      themeCache = await sqlGet("SELECT * FROM site_themes WHERE active=1 LIMIT 1");
      themeCacheUntil = Date.now() + 30_000;
    }
    const row = themeCache;
    const etag = `W/"${createHash("sha1").update(`${row?.id || "classic"}:${row?.updated_at || "base"}`).digest("hex")}"`;
    res.setHeader("Content-Type", "text/css; charset=utf-8"); res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=60"); res.setHeader("ETag", etag);
    if (req?.headers?.["if-none-match"] === etag) { res.writeHead(304); return res.end(); }
    if (!row || row.id === "classic") { res.writeHead(200); return res.end(""); }
    const vars = parseObject(row.vars); const cssVars = ["--background", "--card", "--foreground", "--muted-foreground", "--primary", "--border"].map((key) => `${key}:${vars[key]}`).concat([`--radius:${vars["--radius"]}px`, `--font-sans:${FONT_VALUES[vars["--font-sans"]]}`]);
    res.writeHead(200); res.end(`:root{${cssVars.join(";")}}`);
  }

  async function handle(req, res, url) {
    const path = url.pathname;
    if (path === "/api/testimonials") {
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "method_not_allowed" }), true;
      await deps.ensureTables();
      const rows = await sqlAll("SELECT name,detail,text FROM testimonials WHERE published=1 AND consent=1 ORDER BY created_at DESC,id LIMIT 6");
      res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=60");
      sendJson(res, 200, { testimonials: rows.map(({ name, detail, text }) => ({ name, detail, text })) });
      return true;
    }
    if (path === "/api/site-images" && req.method === "GET") { await deps.ensureTables(); await publicImages(res); return true; }
    if (path === "/theme.css" && req.method === "GET") { await deps.ensureTables(); await themeCss(res, req); return true; }
    if (path.startsWith("/media/")) {
      if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { ok: false, error: "method_not_allowed" }), true;
      await deps.ensureTables(); let assetId; try { assetId = decodeURIComponent(path.slice(7)); } catch { sendJson(res, 404, { ok: false, error: "not_found" }); return true; }
      if (req.method === "HEAD") { const row = await sqlGet("SELECT mime,size FROM media_assets WHERE id=?", [assetId]); if (!row) return sendJson(res, 404, { ok: false, error: "not_found" }), true; res.setHeader("Content-Type", row.mime); res.setHeader("Content-Length", Number(row.size)); res.setHeader("Cache-Control", "public, max-age=31536000, immutable"); res.writeHead(200); res.end(); return true; }
      await publicMedia(res, assetId, req); return true;
    }
    if (path === "/api/admin/v2/testimonials" || path.startsWith("/api/admin/v2/testimonials/") || path === "/api/admin/v2/media" || path.startsWith("/api/admin/v2/media/") || path === "/api/admin/v2/themes" || path.startsWith("/api/admin/v2/themes/")) {
      await deps.ensureTables();
      await handleAdmin(req, res, req.method, path); return true;
    }
    return false;
  }
  return { handle, getChoices, themeCss, publicMedia };
}
