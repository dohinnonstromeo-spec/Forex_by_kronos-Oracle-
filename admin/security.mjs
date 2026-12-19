import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { ADMIN_PERMISSIONS, ADMIN_ROLES, adminPermissionForPath, roleHasPermission } from "./permissions.mjs";
import { createTotpSecret, totpCode, verifyTotp } from "./totp.mjs";

const IDLE_MS = 8 * 60 * 60 * 1000;
const ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_MS = 48 * 60 * 60 * 1000;
const validRoles = new Set(Object.keys(ADMIN_ROLES));
const roleRank = { super_admin: 100, admin: 80, support: 40, finance: 40, contenu: 40, lecture_seule: 10 };

function tokenHash(value) { return createHash("sha256").update(String(value)).digest("hex"); }
function safeJson(value, fallback) { try { return JSON.parse(value || ""); } catch { return fallback; } }
export function adminClientIp(req) {
  const forwarded = Array.isArray(req.headers["cf-connecting-ip"])
    ? req.headers["cf-connecting-ip"][0]
    : req.headers["cf-connecting-ip"];
  const candidate = String(forwarded || "").trim();
  if (isIP(candidate)) return candidate;
  return String(req.socket?.remoteAddress || "unknown").replace(/[\r\n\0]/g, "").slice(0, 64);
}
function cleanDevice(req) { return String(req.headers["user-agent"] || "Inconnu").replace(/[\r\n\0]/g, " ").slice(0, 180); }

export function createAdminLoginRateLimiter({ windowMs = 15 * 60_000, maxEntries = 10_000 } = {}) {
  const attempts = new Map();
  const isLimited = (key, limit, now = Date.now()) => {
    const prior = attempts.get(key);
    if (prior && now - prior.startedAt < windowMs && prior.count >= limit) return true;
    if (prior && now - prior.startedAt < windowMs) prior.count += 1;
    else {
      if (attempts.size >= maxEntries) {
        for (const [entryKey, entry] of attempts) if (now - entry.startedAt >= windowMs) attempts.delete(entryKey);
      }
      if (!attempts.has(key) && attempts.size >= maxEntries) return true;
      attempts.set(key, { startedAt: now, count: 1 });
    }
    return false;
  };
  isLimited.reset = (key) => attempts.delete(key);
  return isLimited;
}

export async function hasValidTwoFactorReauthentication(user, body, verifyPassword, verifyCode) {
  const password = String(body?.password || "");
  const code = String(body?.currentCode || "");
  if (!password || !code || !verifyPassword(password, user?.passwordHash)) return false;
  try { return Boolean(await verifyCode(user, code)); } catch { return false; }
}

export function createAdminSecurity(deps) {
  const { sqlRun, sqlGet, sqlAll, readBody, sendJson, verifyPassword, hashPassword, passwordNeedsRehash,
    requireAdminToken, sendEmail, env = {}, requestOrigin, logAdminAction } = deps;
  const encryptionKey = env.ADMIN_2FA_ENCRYPTION_KEY && String(env.ADMIN_2FA_ENCRYPTION_KEY).length >= 32
    ? createHash("sha256").update(String(env.ADMIN_2FA_ENCRYPTION_KEY)).digest()
    : null;
  const isLoginRateLimited = createAdminLoginRateLimiter();
  const challenges = new Map();
  let schemaPromise = null;

  async function ensureSchema() {
    if (schemaPromise) return schemaPromise;
    schemaPromise = (async () => {
      await deps.ensureRelationalTables?.();
      await sqlRun(`CREATE TABLE IF NOT EXISTS admin_sessions (
        id text PRIMARY KEY, token_hash text NOT NULL UNIQUE, user_id text NOT NULL,
        device text NOT NULL, ip text NOT NULL, created_at text NOT NULL,
        last_seen_at text NOT NULL, expires_at text NOT NULL, absolute_expires_at text NOT NULL)`);
      await sqlRun("CREATE INDEX IF NOT EXISTS idx_admin_sessions_user ON admin_sessions(user_id)");
      await sqlRun(`CREATE TABLE IF NOT EXISTS admin_invites (
        id text PRIMARY KEY, email text NOT NULL, role text NOT NULL, token_hash text NOT NULL UNIQUE,
        invited_by text NOT NULL, created_at text NOT NULL, expires_at text NOT NULL, used_at text)`);
      await sqlRun(`CREATE TABLE IF NOT EXISTS admin_notifications (
        id text PRIMARY KEY, at text NOT NULL, kind text NOT NULL, target text, detail text)`);
      await sqlRun(`CREATE TABLE IF NOT EXISTS backup_log (
        id text PRIMARY KEY, at text NOT NULL, size integer NOT NULL DEFAULT 0,
        status text NOT NULL, kind text NOT NULL, error text)`);
      await sqlRun("CREATE INDEX IF NOT EXISTS idx_backup_log_at ON backup_log(at)");
    })();
    try { await schemaPromise; } catch (error) { schemaPromise = null; throw error; }
    return schemaPromise;
  }

  function sealSecret(secret) {
    if (!encryptionKey) throw new Error("admin_2fa_encryption_key_required");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
    const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
    return `enc:v1:${iv.toString("base64url")}:${cipher.getAuthTag().toString("base64url")}:${data.toString("base64url")}`;
  }

  function openSecret(value) {
    if (!encryptionKey) throw new Error("admin_2fa_encryption_key_required");
    const parts = String(value).split(":");
    if (parts.length !== 5 || parts[0] !== "enc" || parts[1] !== "v1") throw new Error("admin_2fa_secret_invalid");
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey, Buffer.from(parts[2], "base64url"));
    decipher.setAuthTag(Buffer.from(parts[3], "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(parts[4], "base64url")), decipher.final()]).toString("utf8");
  }

  function setAdminCookie(res, token, req, maxAge = ABSOLUTE_MS / 1000) {
    const secure = env.NODE_ENV === "production" || req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `oracle_admin_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`);
  }
  function clearAdminCookie(res, req) {
    const secure = env.NODE_ENV === "production" || req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `oracle_admin_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`);
  }
  function cookie(req) {
    for (const part of String(req.headers.cookie || "").split(";")) {
      const [key, ...value] = part.trim().split("=");
      if (key === "oracle_admin_session") { try { return decodeURIComponent(value.join("=")); } catch { return ""; } }
    }
    return "";
  }

  async function currentAdminSession(req, { touch = true } = {}) {
    const token = cookie(req);
    if (!token) return null;
    await deps.ensureRelationalTables?.();
    await ensureSchema();
    const now = Date.now();
    const row = await sqlGet(`SELECT s.*, u.email, u.name, u.admin_role, u.admin_suspended,
      u.admin_totp_enabled, u.admin_totp_secret, u.admin_totp_last_counter, u.admin_backup_hashes,
      u.password_hash, u.last_login_at FROM admin_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`, [tokenHash(token)]);
    if (!row || Number(row.admin_suspended) || new Date(row.expires_at).getTime() <= now || new Date(row.absolute_expires_at).getTime() <= now) {
      if (row) await sqlRun("DELETE FROM admin_sessions WHERE id = ?", [row.id]);
      return null;
    }
    const lastSeen = new Date(row.last_seen_at).getTime();
    if (!Number.isFinite(lastSeen) || now - lastSeen > IDLE_MS) {
      await sqlRun("DELETE FROM admin_sessions WHERE id = ?", [row.id]);
      return null;
    }
    if (touch && now - lastSeen > 5 * 60 * 1000) {
      const next = new Date(Math.min(now + IDLE_MS, new Date(row.absolute_expires_at).getTime())).toISOString();
      await sqlRun("UPDATE admin_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?", [new Date(now).toISOString(), next, row.id]);
      row.last_seen_at = new Date(now).toISOString();
      row.expires_at = next;
    }
    return {
      session: { id: row.id, userId: row.user_id, device: row.device, ip: row.ip, createdAt: row.created_at, lastSeenAt: row.last_seen_at },
      user: { id: row.user_id, email: row.email, name: row.name, adminRole: row.admin_role, suspended: Boolean(Number(row.admin_suspended)),
        twoFactorEnabled: Boolean(Number(row.admin_totp_enabled)), twoFactorSecret: row.admin_totp_secret,
        lastTotpCounter: Number(row.admin_totp_last_counter ?? -1), backupHashes: safeJson(row.admin_backup_hashes, []),
        passwordHash: row.password_hash, lastLoginAt: row.last_login_at || null },
    };
  }

  async function requirePermission(req, permission, { allowLegacy = true } = {}) {
    const session = await currentAdminSession(req);
    if (session) {
      const role = session.user.adminRole;
      if (!roleHasPermission(role, permission, req.method)) return { ok: false, status: 403, error: "permission_denied" };
      if (["equipe", "robot_live"].includes(permission) && role === "super_admin" && !session.user.twoFactorEnabled) {
        return { ok: false, status: 403, error: "two_factor_required" };
      }
      return { ok: true, via: "session", user: session.user, session: session.session };
    }
    if (allowLegacy) {
      const legacy = await deps.requireLegacyAdmin?.(req);
      if (legacy?.ok) {
        const role = legacy.via === "token" ? "super_admin" : legacy.user?.adminRole || (legacy.user?.role === "admin" ? "admin" : null);
        if (role && roleHasPermission(role, permission, req.method)) {
          if (["equipe", "robot_live"].includes(permission) && role === "super_admin" && !legacy.user?.adminTwoFactorEnabled && legacy.via !== "token") {
            return { ok: false, status: 403, error: "two_factor_required" };
          }
          return { ...legacy, user: legacy.user || null };
        }
        return { ok: false, status: 403, error: "permission_denied" };
      }
    }
    return { ok: false, status: 401, error: "admin_auth_required" };
  }

  async function createSession(req, res, user) {
    const token = randomBytes(32).toString("base64url");
    const now = new Date();
    const nowIso = now.toISOString();
    const absolute = new Date(now.getTime() + ABSOLUTE_MS).toISOString();
    const expires = new Date(now.getTime() + IDLE_MS).toISOString();
    const id = `ads_${randomBytes(20).toString("hex")}`;
    await sqlRun(`INSERT INTO admin_sessions (id, token_hash, user_id, device, ip, created_at, last_seen_at, expires_at, absolute_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [id, tokenHash(token), user.id, cleanDevice(req), adminClientIp(req), nowIso, nowIso, expires, absolute]);
    setAdminCookie(res, token, req);
  }

  async function consumeTotp(user, code) {
    if (!user.twoFactorSecret) return null;
    const secret = openSecret(user.twoFactorSecret);
    const counter = verifyTotp(secret, code, Date.now(), user.lastTotpCounter);
    if (counter !== null) {
      await sqlRun("UPDATE users SET admin_totp_last_counter = ? WHERE id = ?", [counter, user.id]);
      return true;
    }
    const hashes = user.backupHashes || [];
    const hash = tokenHash(String(code || "").replace(/[^a-z0-9]/gi, "").toUpperCase());
    const index = hashes.indexOf(hash);
    if (index < 0) return false;
    hashes.splice(index, 1);
    await sqlRun("UPDATE users SET admin_backup_hashes = ? WHERE id = ?", [JSON.stringify(hashes), user.id]);
    return true;
  }

  async function actorFor(req) { return await currentAdminSession(req) || await requireAdminToken(req); }
  async function audit(req, actor, action, target, detail) {
    if (typeof logAdminAction === "function") await logAdminAction(req, actor, action, target, detail);
  }
  async function notify(kind, target, detail = {}) {
    await ensureSchema();
    await sqlRun("INSERT INTO admin_notifications (id, at, kind, target, detail) VALUES (?, ?, ?, ?, ?)",
      [`adn_${randomBytes(12).toString("hex")}`, new Date().toISOString(), kind, target || null, JSON.stringify(detail).slice(0, 1000)]);
  }
  async function sendSecurityEmail(email, subject, text) {
    if (typeof sendEmail !== "function") return;
    try { await sendEmail(email, subject, `<p>${text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c])}</p>`); } catch { /* user action must survive email outage */ }
  }

  async function login(req, res) {
    const body = await readBody(req);
    const email = String(body?.email || "").trim().toLowerCase().slice(0, 254);
    const password = String(body?.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length > 1024) return sendJson(res, 400, { ok: false, error: "invalid_request" });
    const ip = adminClientIp(req);
    const emailLimited = isLoginRateLimited(`email:${email}`, 20);
    const ipAndEmailLimited = isLoginRateLimited(`ip-email:${ip}:${email}`, 8);
    if (emailLimited || ipAndEmailLimited) return sendJson(res, 429, { ok: false, error: "admin_login_rate_limited" });
    await ensureSchema();
    const row = await sqlGet("SELECT id, email, name, password_hash, admin_role, admin_suspended, admin_totp_enabled, admin_totp_secret, admin_totp_last_counter, admin_backup_hashes FROM users WHERE email = ?", [email]);
    if (!row || !validRoles.has(row.admin_role) || Number(row.admin_suspended) || !verifyPassword(password, row.password_hash)) {
      return sendJson(res, 401, { ok: false, error: "invalid_credentials" });
    }
    if (passwordNeedsRehash(row.password_hash)) await sqlRun("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", [hashPassword(password), new Date().toISOString(), row.id]);
    if (Number(row.admin_totp_enabled)) {
      const code = String(body?.code || "");
      if (!code) {
        const challenge = randomBytes(32).toString("base64url");
        if (challenges.size > 5000) for (const [k, v] of challenges) if (v.expiresAt <= Date.now()) challenges.delete(k);
        while (challenges.size >= 5000) challenges.delete(challenges.keys().next().value);
        challenges.set(tokenHash(challenge), { userId: row.id, expiresAt: Date.now() + 5 * 60_000, attempts: 0 });
        return sendJson(res, 200, { ok: true, requiresTwoFactor: true, challenge });
      }
      const user = { id: row.id, twoFactorSecret: row.admin_totp_secret, lastTotpCounter: Number(row.admin_totp_last_counter ?? -1), backupHashes: safeJson(row.admin_backup_hashes, []) };
      if (!await consumeTotp(user, code)) return sendJson(res, 401, { ok: false, error: "invalid_two_factor_code" });
    }
    const legacySession = await deps.currentSession(req);
    const priorDevices = legacySession ? [] : await sqlAll("SELECT DISTINCT device FROM admin_sessions WHERE user_id = ? AND device <> ? LIMIT 20", [row.id, cleanDevice(req)]);
    const user = { id: row.id, email: row.email, name: row.name, adminRole: row.admin_role };
    await createSession(req, res, user);
    isLoginRateLimited.reset(`email:${email}`);
    isLoginRateLimited.reset(`ip-email:${ip}:${email}`);
    await sqlRun("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?", [new Date().toISOString(), new Date().toISOString(), row.id]);
    await notify("admin_login", email, { newDevice: Boolean(priorDevices.length) });
    await audit(req, { user, via: "session" }, "admin_login", email, { newDevice: Boolean(priorDevices.length) });
    if (priorDevices.length) await sendSecurityEmail(email, "Nouvel appareil connecté", "Une nouvelle session administrateur vient de se connecter à votre compte.");
    return sendJson(res, 200, { ok: true, user: { email, name: row.name, role: row.admin_role, twoFactorEnabled: Boolean(Number(row.admin_totp_enabled)) } });
  }

  async function route(req, res, url) {
    const path = url.pathname;
    if (path === "/api/admin/login" && req.method === "POST") return login(req, res), true;
    if (path === "/api/admin/login/2fa" && req.method === "POST") {
      const body = await readBody(req);
      const challenge = String(body?.challenge || "");
      const key = tokenHash(challenge);
      const pending = challenges.get(key);
      if (!pending || pending.expiresAt < Date.now() || pending.attempts >= 5) { challenges.delete(key); return sendJson(res, 401, { ok: false, error: "login_challenge_expired" }), true; }
      pending.attempts += 1;
      const row = await sqlGet("SELECT id, email, name, admin_role, admin_suspended, admin_totp_secret, admin_totp_last_counter, admin_backup_hashes FROM users WHERE id = ?", [pending.userId]);
      if (!row || Number(row.admin_suspended)) { challenges.delete(key); return sendJson(res, 401, { ok: false, error: "invalid_credentials" }), true; }
      const user = { id: row.id, twoFactorSecret: row.admin_totp_secret, lastTotpCounter: Number(row.admin_totp_last_counter ?? -1), backupHashes: safeJson(row.admin_backup_hashes, []) };
      if (!await consumeTotp(user, body?.code)) return sendJson(res, 401, { ok: false, error: "invalid_two_factor_code" }), true;
      challenges.delete(key);
      await createSession(req, res, user);
      await sqlRun("UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?", [new Date().toISOString(), new Date().toISOString(), row.id]);
      return sendJson(res, 200, { ok: true, user: { email: row.email, name: row.name, role: row.admin_role, twoFactorEnabled: true } }), true;
    }
    if (path === "/api/account/change-password" && req.method === "POST") {
      const session = await currentAdminSession(req);
      if (!session) return sendJson(res, 401, { ok: false, error: "admin_auth_required" }), true;
      const body = await readBody(req); const oldPassword = String(body?.oldPassword || ""); const newPassword = String(body?.newPassword || "");
      if (newPassword.length < 12 || newPassword.length > 256 || newPassword === oldPassword) return sendJson(res, 400, { ok: false, error: "invalid_new_password" }), true;
      if (!verifyPassword(oldPassword, session.user.passwordHash)) return sendJson(res, 401, { ok: false, error: "current_password_incorrect" }), true;
      await sqlRun("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?", [hashPassword(newPassword), new Date().toISOString(), session.user.id]);
      await sqlRun("DELETE FROM sessions WHERE user_id = ?", [session.user.id]);
      await sqlRun("DELETE FROM admin_sessions WHERE user_id = ? AND id <> ?", [session.user.id, session.session.id]);
      await notify("admin_password_changed", session.user.email);
      await audit(req, { user: session.user, via: "session" }, "admin_password_changed", session.user.email);
      await sendSecurityEmail(session.user.email, "Votre mot de passe a été modifié", "Le mot de passe de votre compte administrateur vient d'être modifié.");
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/admin/logout" && req.method === "POST") {
      const session = await currentAdminSession(req);
      if (session) await sqlRun("DELETE FROM admin_sessions WHERE id = ?", [session.session.id]);
      clearAdminCookie(res, req);
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/admin/invite/accept" && req.method === "POST") {
      const body = await readBody(req); const token = String(body?.token || ""); const password = String(body?.password || ""); const name = String(body?.name || "").trim().slice(0, 120);
      if (!/^[A-Za-z0-9_-]{40,60}$/.test(token) || password.length < 12 || password.length > 256 || name.length < 2) return sendJson(res, 400, { ok: false, error: "invalid_invitation" }), true;
      await ensureSchema(); const now = new Date().toISOString();
      const invite = await sqlGet("SELECT id,email,role,expires_at,used_at FROM admin_invites WHERE token_hash = ?", [tokenHash(token)]);
      if (!invite || invite.used_at || new Date(invite.expires_at).getTime() <= Date.now()) return sendJson(res, 400, { ok: false, error: "invitation_expired_or_used" }), true;
      if (await sqlGet("SELECT id FROM users WHERE email = ?", [invite.email])) return sendJson(res, 409, { ok: false, error: "email_already_registered" }), true;
      const claimed = await sqlRun("UPDATE admin_invites SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?", [now, invite.id, now]);
      if (Number(deps.pgPool ? claimed.rowCount : claimed.changes) !== 1) return sendJson(res, 409, { ok: false, error: "invitation_already_used" }), true;
      const id = `usr_${randomBytes(16).toString("hex")}`;
      try {
        await sqlRun(`INSERT INTO users (id,name,email,password_hash,plan,role,created_at,updated_at,admin_role,admin_suspended,admin_totp_enabled,admin_totp_last_counter,admin_backup_hashes)
          VALUES (?,?,?,?,'free','user',?,?,?,0,0,-1,'[]')`, [id,name,invite.email,hashPassword(password),now,now,invite.role]);
      } catch {
        return sendJson(res, 409, { ok: false, error: "account_creation_failed" }), true;
      }
      await notify("admin_invite_accepted", invite.email, { role: invite.role });
      await audit(req, { user: { email: invite.email }, via: "session" }, "admin_invite_accepted", invite.email, { role: invite.role });
      await sendSecurityEmail(invite.email, "Votre accès administrateur est créé", "Votre compte administrateur a été créé. Activez la double authentification après connexion.");
      return sendJson(res, 200, { ok: true }), true;
    }
    if (!path.startsWith("/api/admin/v2/")) return false;
    const session = await currentAdminSession(req);
    if (!session) return sendJson(res, 401, { ok: false, error: "admin_auth_required" }), true;
    if (path === "/api/admin/v2/me" && req.method === "GET") {
      return sendJson(res, 200, { ok: true, user: { email: session.user.email, name: session.user.name, role: session.user.adminRole, twoFactorEnabled: session.user.twoFactorEnabled } }), true;
    }
    const actor = { user: session.user, via: "session" };
    if (path === "/api/admin/v2/sessions" && req.method === "GET") {
      await ensureSchema();
      const rows = await sqlAll("SELECT id, device, ip, created_at, last_seen_at FROM admin_sessions WHERE user_id = ? ORDER BY last_seen_at DESC LIMIT 50", [session.user.id]);
      return sendJson(res, 200, { ok: true, sessions: rows.map((row) => ({ id: row.id, device: row.device, ip: row.ip, createdAt: row.created_at, lastSeenAt: row.last_seen_at, current: row.id === session.session.id })) }), true;
    }
    if (path === "/api/admin/v2/sessions/revoke" && req.method === "POST") {
      const body = await readBody(req); const id = String(body?.id || "");
      if (!/^ads_[a-f0-9]{40}$/.test(id)) return sendJson(res, 400, { ok: false, error: "invalid_session_id" }), true;
      const result = await sqlRun("DELETE FROM admin_sessions WHERE id = ? AND user_id = ? AND id <> ?", [id, session.user.id, session.session.id]);
      const count = Number(deps.pgPool ? result.rowCount : result.changes);
      return sendJson(res, count ? 200 : 404, { ok: Boolean(count), error: count ? undefined : "session_not_found" }), true;
    }
    if (path === "/api/admin/v2/sessions/revoke-others" && req.method === "POST") {
      await sqlRun("DELETE FROM admin_sessions WHERE user_id = ? AND id <> ?", [session.user.id, session.session.id]);
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/admin/v2/2fa/setup" && req.method === "POST") {
      const body = await readBody(req);
      if (session.user.twoFactorEnabled) {
        const currentCodeValid = (user, code) => {
          if (!user.twoFactorSecret) return false;
          const secret = openSecret(user.twoFactorSecret);
          return verifyTotp(secret, code, Date.now(), user.lastTotpCounter) !== null;
        };
        if (!await hasValidTwoFactorReauthentication(session.user, body, verifyPassword, currentCodeValid)) {
          return sendJson(res, 401, { ok: false, error: "reauthentication_failed" }), true;
        }
      }
      const secret = createTotpSecret();
      await sqlRun("UPDATE users SET admin_totp_pending = ? WHERE id = ?", [sealSecret(secret), session.user.id]);
      const issuer = encodeURIComponent("Oracle Command Center");
      const label = encodeURIComponent(session.user.email);
      return sendJson(res, 200, { ok: true, secret, otpauthUri: `otpauth://totp/${issuer}:${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30` }), true;
    }
    if (path === "/api/admin/v2/2fa/enable" && req.method === "POST") {
      const body = await readBody(req); const row = await sqlGet("SELECT admin_totp_pending FROM users WHERE id = ?", [session.user.id]);
      if (!row?.admin_totp_pending) return sendJson(res, 409, { ok: false, error: "two_factor_setup_missing" }), true;
      if (session.user.twoFactorEnabled && !await hasValidTwoFactorReauthentication(session.user, body, verifyPassword, consumeTotp)) {
        return sendJson(res, 401, { ok: false, error: "reauthentication_failed" }), true;
      }
      const secret = openSecret(row.admin_totp_pending); const counter = verifyTotp(secret, body?.code);
      if (counter === null) return sendJson(res, 400, { ok: false, error: "invalid_two_factor_code" }), true;
      const codes = Array.from({ length: 10 }, () => `${randomBytes(2).toString("hex").toUpperCase()}-${randomBytes(2).toString("hex").toUpperCase()}`);
      const hashes = codes.map((code) => tokenHash(code.replace(/-/g, "")));
      await sqlRun("UPDATE users SET admin_totp_secret = ?, admin_totp_pending = NULL, admin_totp_enabled = 1, admin_totp_last_counter = ?, admin_backup_hashes = ? WHERE id = ?", [row.admin_totp_pending, counter, JSON.stringify(hashes), session.user.id]);
      await notify("two_factor_enabled", session.user.email);
      await audit(req, actor, "two_factor_enabled", session.user.email);
      await sendSecurityEmail(session.user.email, "Double authentification activée", "La double authentification vient d'être activée sur votre compte administrateur.");
      return sendJson(res, 200, { ok: true, backupCodes: codes }), true;
    }
    if (path === "/api/admin/v2/2fa/disable" && req.method === "POST") {
      const body = await readBody(req);
      if (!verifyPassword(body?.password, session.user.passwordHash) || !await consumeTotp(session.user, body?.code)) return sendJson(res, 401, { ok: false, error: "reauthentication_failed" }), true;
      await sqlRun("UPDATE users SET admin_totp_secret = NULL, admin_totp_pending = NULL, admin_totp_enabled = 0, admin_totp_last_counter = -1, admin_backup_hashes = '[]' WHERE id = ?", [session.user.id]);
      await notify("two_factor_disabled", session.user.email); await audit(req, actor, "two_factor_disabled", session.user.email);
      await sendSecurityEmail(session.user.email, "Double authentification désactivée", "La double authentification a été désactivée sur votre compte administrateur.");
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/admin/v2/team" && req.method === "GET") {
      if (!roleHasPermission(session.user.adminRole, "equipe", req.method)) return sendJson(res, 403, { ok: false, error: "permission_denied" }), true;
      const rows = await sqlAll("SELECT id, email, name, admin_role, admin_suspended, admin_totp_enabled, last_login_at FROM users WHERE admin_role IS NOT NULL ORDER BY email LIMIT 500");
      const roles = Object.entries(ADMIN_ROLES).map(([id, permissions]) => ({ id, permissions }));
      return sendJson(res, 200, { ok: true, members: rows.map((row) => ({ id: row.id, email: row.email, name: row.name, role: row.admin_role, suspended: Boolean(Number(row.admin_suspended)), twoFactor: Boolean(Number(row.admin_totp_enabled)), lastLoginAt: row.last_login_at || null })), roles, permissions: ADMIN_PERMISSIONS }), true;
    }
    if (path === "/api/admin/v2/team/invite" && req.method === "POST") {
      if (session.user.adminRole !== "super_admin" || !session.user.twoFactorEnabled) return sendJson(res, 403, { ok: false, error: "two_factor_super_admin_required" }), true;
      const body = await readBody(req); const email = String(body?.email || "").trim().toLowerCase(); const role = String(body?.role || "");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !validRoles.has(role) || role === "super_admin") return sendJson(res, 400, { ok: false, error: "invalid_invitation" }), true;
      if (await sqlGet("SELECT id FROM users WHERE email = ?", [email])) return sendJson(res, 409, { ok: false, error: "email_already_registered" }), true;
      const inviteToken = randomBytes(32).toString("base64url"); const id = `adi_${randomBytes(16).toString("hex")}`; const now = new Date(); const expiresAt = new Date(now.getTime() + INVITE_MS).toISOString();
      await ensureSchema(); await sqlRun("INSERT INTO admin_invites (id,email,role,token_hash,invited_by,created_at,expires_at) VALUES (?,?,?,?,?,?,?)", [id,email,role,tokenHash(inviteToken),session.user.id,now.toISOString(),expiresAt]);
      const origin = requestOrigin(req); const urlToAccept = `${origin}/admin/invite?token=${encodeURIComponent(inviteToken)}`;
      const mail = await sendEmail?.(email, "Invitation à l'espace administrateur", `<p>Vous avez été invité à l'espace admin. <a href="${urlToAccept}">Choisir votre mot de passe</a>. Le lien expire dans 48 heures.</p>`);
      if (!mail?.ok) { await sqlRun("DELETE FROM admin_invites WHERE id = ?", [id]); return sendJson(res, 503, { ok: false, error: "invitation_email_unavailable" }), true; }
      await notify("team_invite", email, { role }); await audit(req, actor, "team_invite", email, { role });
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/admin/v2/team/role" && req.method === "POST") {
      const body = await readBody(req); const id = String(body?.id || ""); const role = String(body?.role || "");
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || !validRoles.has(role)) return sendJson(res, 400, { ok: false, error: "invalid_role_update" }), true;
      const target = await sqlGet("SELECT id,email,admin_role,admin_suspended FROM users WHERE id = ? AND admin_role IS NOT NULL", [id]);
      if (!target) return sendJson(res, 404, { ok: false, error: "admin_not_found" }), true;
      if (target.admin_role === "super_admin" && session.user.adminRole !== "super_admin") return sendJson(res, 403, { ok: false, error: "cannot_modify_super_admin" }), true;
      if (session.user.adminRole !== "super_admin" && (role === "super_admin" || roleRank[role] > roleRank[session.user.adminRole])) return sendJson(res, 403, { ok: false, error: "cannot_grant_higher_role" }), true;
      if (target.admin_role === "super_admin" && role !== "super_admin") {
        const count = await sqlGet("SELECT COUNT(*) AS n FROM users WHERE admin_role = 'super_admin' AND admin_suspended = 0");
        if (Number(count?.n) <= 1) return sendJson(res, 409, { ok: false, error: "last_super_admin" }), true;
      }
      await sqlRun("UPDATE users SET admin_role = ?, updated_at = ? WHERE id = ?", [role, new Date().toISOString(), id]);
      await sqlRun("DELETE FROM admin_sessions WHERE user_id = ?", [id]);
      await notify("team_role_changed", target.email, { before: target.admin_role, after: role });
      await audit(req, actor, "team_role_changed", target.email, { before: target.admin_role, after: role });
      await sendSecurityEmail(target.email, "Votre rôle administrateur a changé", `Votre rôle est maintenant ${role}. Toutes vos anciennes sessions ont été fermées.`);
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/admin/v2/team/suspend" && req.method === "POST") {
      const body = await readBody(req); const id = String(body?.id || "");
      if (!/^[A-Za-z0-9_-]{1,100}$/.test(id) || typeof body?.suspended !== "boolean") return sendJson(res, 400, { ok: false, error: "invalid_suspension" }), true;
      const target = await sqlGet("SELECT id,email,admin_role,admin_suspended FROM users WHERE id = ? AND admin_role IS NOT NULL", [id]);
      if (!target) return sendJson(res, 404, { ok: false, error: "admin_not_found" }), true;
      if (target.admin_role === "super_admin" && session.user.adminRole !== "super_admin") return sendJson(res, 403, { ok: false, error: "cannot_modify_super_admin" }), true;
      if (target.admin_role === "super_admin" && body.suspended) {
        const count = await sqlGet("SELECT COUNT(*) AS n FROM users WHERE admin_role = 'super_admin' AND admin_suspended = 0");
        if (Number(count?.n) <= 1) return sendJson(res, 409, { ok: false, error: "last_super_admin" }), true;
      }
      await sqlRun("UPDATE users SET admin_suspended = ?, updated_at = ? WHERE id = ?", [body.suspended ? 1 : 0, new Date().toISOString(), id]);
      if (body.suspended) await sqlRun("DELETE FROM admin_sessions WHERE user_id = ?", [id]);
      await notify("team_suspension_changed", target.email, { before: Boolean(Number(target.admin_suspended)), after: body.suspended });
      await audit(req, actor, "team_suspension_changed", target.email, { before: Boolean(Number(target.admin_suspended)), after: body.suspended });
      await sendSecurityEmail(target.email, body.suspended ? "Accès administrateur suspendu" : "Accès administrateur réactivé", body.suspended ? "Votre accès administrateur a été suspendu." : "Votre accès administrateur a été réactivé.");
      return sendJson(res, 200, { ok: true }), true;
    }
    if (path === "/api/admin/v2/backups" && req.method === "GET") {
      await ensureSchema(); const rows = await sqlAll("SELECT id,at,size,status,kind FROM backup_log ORDER BY at DESC LIMIT 50");
      const last = await sqlGet("SELECT at FROM backup_log WHERE status = 'ok' ORDER BY at DESC LIMIT 1");
      const lastOkTime = last?.at ? new Date(last.at).getTime() : 0;
      if (!lastOkTime || Date.now() - lastOkTime > 36 * 60 * 60 * 1000) {
        const priorAlert = await sqlGet("SELECT at FROM admin_notifications WHERE kind = 'backup_stale' ORDER BY at DESC LIMIT 1");
        if (!priorAlert || Date.now() - new Date(priorAlert.at).getTime() > 36 * 60 * 60 * 1000) {
          await notify("backup_stale", session.user.email, { lastOkAt: last?.at || null });
        }
      }
      return sendJson(res, 200, { ok: true, lastOkAt: last?.at || null, backups: rows.map((row) => ({ ...row, size: Number(row.size) || 0 })) }), true;
    }
    return false;
  }

  return { ensureSchema, currentAdminSession, requirePermission, route, setAdminCookie, clearAdminCookie, sealSecret, openSecret, notify };
}
