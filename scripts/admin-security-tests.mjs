import { test } from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { adminPermissionForPath, roleHasPermission } from "../admin/permissions.mjs";
import { adminClientIp, createAdminLoginRateLimiter, hasValidTwoFactorReauthentication } from "../admin/security.mjs";
import { PASSWORD_ITERATIONS, hashPassword, passwordNeedsRehash, verifyPassword } from "../admin/passwords.mjs";
import { totpCode, verifyTotp } from "../admin/totp.mjs";
import { consumeRobotAdminAttempt, publicLastBrokerError, robotOpeningBlockReason } from "../admin/robot-safety.mjs";

test("admin permission map covers legacy admin endpoints and keeps support scoped", () => {
  assert.equal(adminPermissionForPath("/api/admin/grant-premium"), "membres");
  assert.equal(adminPermissionForPath("/api/admin/auto-trade/authorize-live"), "robot_live");
  assert.equal(adminPermissionForPath("/api/admin/mt5-licenses"), "licences");
  assert.equal(adminPermissionForPath("/api/admin/v2/finance/summary"), "finance");
  assert.equal(adminPermissionForPath("/api/admin/v2/media"), "contenu");
  assert.equal(adminPermissionForPath("/api/admin/v2/media/slot"), "contenu");
  assert.equal(adminPermissionForPath("/api/admin/v2/testimonials"), "contenu");
  assert.equal(adminPermissionForPath("/api/admin/v2/testimonials/publish"), "contenu");
  assert.equal(adminPermissionForPath("/api/admin/v2/themes"), "theme");
  assert.equal(adminPermissionForPath("/api/admin/v2/themes/activate"), "theme");
  assert.equal(adminPermissionForPath("/api/admin/v2/campaigns"), "theme");
  assert.equal(adminPermissionForPath("/api/admin/v2/campaigns/save"), "theme");
  assert.equal(adminPermissionForPath("/api/admin/v2/overview"), "overview");
  assert.equal(adminPermissionForPath("/api/admin/audit"), "equipe");
  assert.equal(adminPermissionForPath("/api/admin/v2/backups"), "equipe");
  assert.equal(adminPermissionForPath("/api/admin/mt5-licenses/config"), "licences_config");
  assert.equal(roleHasPermission("support", "membres", "GET"), true);
  for (const role of ["support", "finance", "contenu"]) assert.equal(roleHasPermission(role, "overview", "GET"), true);
  assert.equal(roleHasPermission("support", "finance", "GET"), false);
  assert.equal(roleHasPermission("lecture_seule", "finance", "GET"), false);
  assert.equal(roleHasPermission("lecture_seule", "finance", "POST"), false);
  assert.equal(roleHasPermission("lecture_seule", "overview", "GET"), true);
  assert.equal(roleHasPermission("lecture_seule", "equipe", "GET"), false);
  assert.equal(roleHasPermission("lecture_seule", "licences_config", "GET"), false);
  assert.equal(roleHasPermission("lecture_seule", "self", "POST"), false);
});

test("admin login limiter caps one email across IP changes and ignores spoofed X-Forwarded-For", () => {
  const limit = createAdminLoginRateLimiter();
  const clientIp = adminClientIp({ headers: { "x-forwarded-for": "198.51.100.1" }, socket: { remoteAddress: "203.0.113.8" } });
  assert.equal(clientIp, "203.0.113.8");
  assert.equal(adminClientIp({ headers: { "x-forwarded-for": "198.51.100.2", "cf-connecting-ip": "192.0.2.4" }, socket: { remoteAddress: "203.0.113.8" } }), "192.0.2.4");
  for (let attempt = 0; attempt < 20; attempt += 1) {
    assert.equal(limit(`ip-email:198.51.100.${attempt + 1}:admin@example.test`, 8, 1000 + attempt), false);
    assert.equal(limit("email:admin@example.test", 20, 1000 + attempt), false);
  }
  assert.equal(limit("email:admin@example.test", 20, 2000), true);
  assert.equal(limit("email:other@example.test", 20, 2000), false);
  limit.reset("email:admin@example.test");
  assert.equal(limit("email:admin@example.test", 20, 2001), false);
  assert.equal(limit("email:admin@example.test", 20, 15 * 60_000 + 1001), false);
});

test("2FA reconfiguration proof requires both current password and current TOTP", async () => {
  const user = { passwordHash: "stored-hash" };
  const checkPassword = (password, hash) => password === "correct-password" && hash === "stored-hash";
  const checkCode = (_user, code) => code === "123456";
  assert.equal(await hasValidTwoFactorReauthentication(user, {}, checkPassword, checkCode), false);
  assert.equal(await hasValidTwoFactorReauthentication(user, { password: "wrong", currentCode: "123456" }, checkPassword, checkCode), false);
  assert.equal(await hasValidTwoFactorReauthentication(user, { password: "correct-password", currentCode: "000000" }, checkPassword, checkCode), false);
  assert.equal(await hasValidTwoFactorReauthentication(user, { password: "correct-password", currentCode: "123456" }, checkPassword, checkCode), true);
});

test("TOTP follows RFC 6238 and rejects replayed counters", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const code = totpCode(secret, 59_000);
  assert.equal(code, "287082");
  assert.equal(verifyTotp(secret, code, 59_000, -1), 1);
  assert.equal(verifyTotp(secret, code, 59_000, 1), null);
  assert.equal(verifyTotp(secret, "000000", 59_000, -1), null);
});

test("robot opening guard blocks pause, expired approval and revoked live access only for new entries", () => {
  assert.equal(robotOpeningBlockReason({ paused: true }), "trading_paused");
  assert.equal(robotOpeningBlockReason({ paused: false, source: "manual", brokerSlot: "demo" }), null);
  assert.equal(robotOpeningBlockReason({ paused: false, source: "auto_signal", account: { approval_status: "revoked", approved_until: new Date(Date.now() + 60_000).toISOString() } }), "auto_trade_not_authorized");
  assert.equal(robotOpeningBlockReason({ paused: false, source: "auto_signal", account: { approval_status: "approved", approved_until: new Date(Date.now() - 1).toISOString() } }), "auto_trade_not_authorized");
  assert.equal(robotOpeningBlockReason({ paused: false, source: "auto_signal", account: { approval_status: "approved", approved_until: new Date(Date.now() + 60_000).toISOString() } }), null);
  assert.equal(robotOpeningBlockReason({ paused: false, source: "auto_scalp", account: { scalp_enabled: 1, user_scalp_enabled: 1 } }), null);
  assert.equal(robotOpeningBlockReason({ paused: false, source: "auto_scalp", account: { scalp_enabled: 0, user_scalp_enabled: 1 } }), "auto_trade_not_authorized");
  assert.equal(robotOpeningBlockReason({ paused: false, brokerSlot: "live", account: { live_trading_authorized: 0 } }), "live_trading_not_authorized");
});

test("robot broker diagnostics are redacted and admin limits count by method", async () => {
  const stamp = new Date().toISOString();
  const error = publicLastBrokerError("error: broker_http_401 token=secret", stamp);
  assert.match(error.message, /refusé l’authentification/);
  assert.equal(error.at, stamp);
  assert.equal(JSON.stringify(error).includes("secret"), false);
  assert.equal(publicLastBrokerError("ok", stamp), null);
  let count = 0;
  const incrementRateLimitEntry = async (kind, key, windowMs) => {
    count += 1;
    assert.equal(kind, "admin-robot-write");
    assert.equal(key, "ip:admin1");
    assert.equal(windowMs, 60_000);
    return { count, firstAttemptAt: Date.now() };
  };
  const consume = () => consumeRobotAdminAttempt({ req: { method: "POST" }, admin: { user: { id: "admin1" } }, incrementRateLimitEntry, fingerprint: () => "ip" });
  for (let index = 0; index < 30; index += 1) assert.equal((await consume()).ok, true);
  assert.equal((await consume()).ok, false);
});

test("admin password hashes use 600000 PBKDF2 rounds and keep legacy hashes verifiable", () => {
  const password = "OldPassword123!";
  const salt = "0123456789abcdef0123456789abcdef";
  const oldHash = pbkdf2Sync(password, salt, 120_000, 32, "sha256").toString("hex");
  const legacy = `pbkdf2_sha256$120000$${salt}$${oldHash}`;
  assert.equal(verifyPassword(password, legacy), true);
  assert.equal(passwordNeedsRehash(legacy), true);
  const current = hashPassword(password);
  assert.equal(current.split("$")[1], String(PASSWORD_ITERATIONS));
  assert.equal(verifyPassword(password, current), true);
  assert.equal(passwordNeedsRehash(current), false);
  assert.equal(verifyPassword("wrong", current), false);
});
