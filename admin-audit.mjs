import { randomUUID } from "node:crypto";

let database = null;
let ready = false;

export function configureAdminAudit({ sqlRun, sqlAll }) {
  if (typeof sqlRun !== "function" || typeof sqlAll !== "function") {
    throw new TypeError("admin_audit_database_required");
  }
  database = { sqlRun, sqlAll };
  ready = false;
}

async function ensureTable() {
  if (!database) throw new Error("admin_audit_not_configured");
  if (ready) return;
  await database.sqlRun(`CREATE TABLE IF NOT EXISTS admin_audit_log (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    detail TEXT NOT NULL DEFAULT '{}',
    ip TEXT
  )`);
  await database.sqlRun("CREATE INDEX IF NOT EXISTS idx_admin_audit_at ON admin_audit_log(at DESC)");
  ready = true;
}

export async function logAdminAction({ actor, action, target = null, detail = {}, ip = null } = {}) {
  await ensureTable();
  const safeAction = String(action || "").trim().slice(0, 100);
  if (!safeAction) throw new TypeError("admin_audit_action_required");
  const safeDetail = JSON.stringify(detail && typeof detail === "object" ? detail : { value: String(detail) }).slice(0, 4000);
  await database.sqlRun(
    "INSERT INTO admin_audit_log (id, at, actor, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [randomUUID(), new Date().toISOString(), String(actor || "admin inconnu").slice(0, 200), safeAction,
      target == null ? null : String(target).slice(0, 300), safeDetail, ip == null ? null : String(ip).slice(0, 100)],
  );
}

export async function listAdminAudit({ limit = 100, before = null } = {}) {
  await ensureTable();
  const safeLimit = Math.max(1, Math.min(5000, Math.trunc(Number(limit) || 100)));
  if (before) {
    return await database.sqlAll(
      "SELECT id, at, actor, action, target, detail, ip FROM admin_audit_log WHERE at < ? ORDER BY at DESC, id DESC LIMIT ?",
      [before, safeLimit],
    );
  }
  return await database.sqlAll(
    "SELECT id, at, actor, action, target, detail, ip FROM admin_audit_log ORDER BY at DESC, id DESC LIMIT ?",
    [safeLimit],
  );
}
