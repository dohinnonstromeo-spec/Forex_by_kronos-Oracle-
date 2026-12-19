import { test } from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync } from "node:crypto";
import { adminPermissionForPath, roleHasPermission } from "../admin/permissions.mjs";
import { PASSWORD_ITERATIONS, hashPassword, passwordNeedsRehash, verifyPassword } from "../admin/passwords.mjs";
import { totpCode, verifyTotp } from "../admin/totp.mjs";

test("admin permission map covers legacy admin endpoints and keeps support scoped", () => {
  assert.equal(adminPermissionForPath("/api/admin/grant-premium"), "membres");
  assert.equal(adminPermissionForPath("/api/admin/auto-trade/authorize-live"), "robot_live");
  assert.equal(adminPermissionForPath("/api/admin/mt5-licenses"), "licences");
  assert.equal(adminPermissionForPath("/api/admin/v2/finance/summary"), "finance");
  assert.equal(adminPermissionForPath("/api/admin/v2/media"), "contenu");
  assert.equal(adminPermissionForPath("/api/admin/v2/media/slot"), "contenu");
  assert.equal(adminPermissionForPath("/api/admin/v2/themes"), "theme");
  assert.equal(adminPermissionForPath("/api/admin/v2/themes/activate"), "theme");
  assert.equal(roleHasPermission("support", "membres", "GET"), true);
  assert.equal(roleHasPermission("support", "finance", "GET"), false);
  assert.equal(roleHasPermission("lecture_seule", "finance", "GET"), true);
  assert.equal(roleHasPermission("lecture_seule", "finance", "POST"), false);
});

test("TOTP follows RFC 6238 and rejects replayed counters", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  const code = totpCode(secret, 59_000);
  assert.equal(code, "287082");
  assert.equal(verifyTotp(secret, code, 59_000, -1), 1);
  assert.equal(verifyTotp(secret, code, 59_000, 1), null);
  assert.equal(verifyTotp(secret, "000000", 59_000, -1), null);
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
