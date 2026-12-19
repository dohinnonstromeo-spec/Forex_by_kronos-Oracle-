import { randomUUID } from "node:crypto";

// Journal d'audit des actions admin. Fonctionne avec les helpers sqlRun / sqlAll.
function run(db, sql, params = []) { return (db.run || db.sqlRun).call(db, sql, params); }
function all(db, sql, params = []) { return (db.all || db.sqlAll).call(db, sql, params); }

function safeDetail(value, depth = 0) {
  if (depth > 4) return "[truncated]";
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => safeDetail(item, depth + 1));
  if (!value || typeof value !== "object") return typeof value === "string" ? value.slice(0, 250) : value;
  const out = {};
  for (const [key, item] of Object.entries(value).slice(0, 40)) {
    if (/(?:token|secret|password|credential|authorization|api.?key|account.?id)/i.test(key)) out[key] = "[redacted]";
    else out[key] = safeDetail(item, depth + 1);
  }
  return out;
}

export async function ensureAuditTable(db) {
  await run(db, `CREATE TABLE IF NOT EXISTS admin_audit_log (
    id text PRIMARY KEY, at text NOT NULL, actor text, action text NOT NULL,
    target text, detail text, ip text)`);
}

export async function logAdminAction(db, req, admin, action, target = null, detail = null) {
  try {
    await ensureAuditTable(db);
    const actor = admin?.user?.email || (admin?.via === "token" ? "token-admin" : "inconnu");
    const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim().slice(0, 64);
    await run(db,
      `INSERT INTO admin_audit_log (id, at, actor, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [randomUUID(), new Date().toISOString(), actor, action, target,
        detail ? JSON.stringify(safeDetail(detail)).slice(0, 1000) : null, ip],
    );
  } catch (error) {
    console.error("audit_log_failed"); // ne jamais bloquer l'action admin ni afficher une erreur pouvant contenir des données
  }
}

export async function listAdminAudit(db, limit = 150) {
  await ensureAuditTable(db);
  return all(db,
    `SELECT id, at, actor, action, target, detail, ip FROM admin_audit_log ORDER BY at DESC LIMIT ?`,
    [Math.max(1, Math.min(500, Number(limit) || 150))],
  );
}
