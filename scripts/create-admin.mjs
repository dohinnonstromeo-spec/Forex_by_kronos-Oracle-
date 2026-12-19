import { readFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import pg from "pg";
import { hashPassword } from "../admin/passwords.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

async function loadEnv(path) {
  const out = {};
  if (existsSync(path)) {
    const raw = await readFile(path, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const value = line.trim();
      const match = value && !value.startsWith("#") && value.match(/^([\w.-]+)\s*=\s*(.*)$/);
      if (match) out[match[1]] = match[2].trim().replace(/^["']|["']$/g, "");
    }
  }
  return { ...out, ...process.env };
}

function askHidden(label) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY || !process.stdin.setRawMode) return reject(new Error("Run this command in an interactive terminal."));
    const stdin = process.stdin;
    const stdout = process.stdout;
    let value = "";
    stdout.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    const finish = (error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      stdout.write("\n");
      error ? reject(error) : resolve(value);
    };
    const onData = (chunk) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003") return finish(new Error("Cancelled."));
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " " && char <= "~" && value.length < 256) value += char;
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const emailArg = process.argv.find((arg) => arg.startsWith("--email="))?.slice(8)
    || (process.argv.includes("--email") ? process.argv[process.argv.indexOf("--email") + 1] : "");
  const resetPasswordArg = process.argv.includes("--reset-password");
  const email = String(emailArg || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error("Usage: node scripts/create-admin.mjs --email admin@example.com [--reset-password]");
  const env = await loadEnv(join(root, "secret.dev"));
  const hasTwoFactorEncryptionKey = String(env.ADMIN_2FA_ENCRYPTION_KEY || "").length >= 32;
  if (!hasTwoFactorEncryptionKey && !resetPasswordArg) throw new Error("Set ADMIN_2FA_ENCRYPTION_KEY (32 characters minimum) before creating an admin.");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const name = resetPasswordArg ? "Administrateur" : (await prompt.question("Nom du super administrateur : ")).trim().slice(0, 120);
  prompt.close();
  if (!resetPasswordArg && name.length < 2) throw new Error("Name must contain at least 2 characters.");
  const password = await askHidden(`${resetPasswordArg ? "Nouveau mot de passe" : "Mot de passe"} (12 caractères minimum, saisie masquée) : `);
  const confirmation = await askHidden("Confirmer le mot de passe : ");
  if (password.length < 12 || password !== confirmation) throw new Error("Password confirmation failed or password is too short.");

  let db;
  let selectUser;
  let createUser;
  let promoteUser;
  let resetAdminPassword;
  if (env.DATABASE_URL) {
    const pool = new pg.Pool({ connectionString: env.DATABASE_URL, ssl: { rejectUnauthorized: String(env.DATABASE_SSL_REJECT_UNAUTHORIZED || "true") !== "false" } });
    db = pool;
    await pool.query(`CREATE TABLE IF NOT EXISTS users (
      id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, password_hash text NOT NULL,
      plan text NOT NULL DEFAULT 'free', role text NOT NULL DEFAULT 'user', premium_until text,
      manual_premium integer NOT NULL DEFAULT 0, premium_source text, preferences text NOT NULL DEFAULT '{}',
      usage text NOT NULL DEFAULT '{}', created_at text NOT NULL, updated_at text NOT NULL, last_login_at text)`);
    selectUser = async () => (await pool.query("SELECT id FROM users WHERE email = $1", [email])).rows[0];
    createUser = async (id, hash, now) => pool.query("INSERT INTO users (id,name,email,password_hash,plan,role,created_at,updated_at,admin_role,admin_suspended,admin_totp_enabled,admin_totp_last_counter,admin_backup_hashes) VALUES ($1,$2,$3,$4,'free','user',$5,$5,'super_admin',0,0,-1,'[]')", [id,name,email,hash,now]);
    promoteUser = async (id, now) => pool.query("UPDATE users SET admin_role='super_admin',admin_suspended=0,updated_at=$1 WHERE id=$2", [now,id]);
    resetAdminPassword = async (id, hash, now) => pool.query("UPDATE users SET password_hash=$1,admin_role='super_admin',admin_suspended=0,updated_at=$2 WHERE id=$3", [hash,now,id]);
  } else {
    const file = env.SQLITE_DB_PATH ? resolve(env.SQLITE_DB_PATH) : join(root, "data", "oracle.db");
    await mkdir(dirname(file), { recursive: true });
    db = new DatabaseSync(file);
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(`CREATE TABLE IF NOT EXISTS users (
      id text PRIMARY KEY, name text NOT NULL, email text NOT NULL UNIQUE, password_hash text NOT NULL,
      plan text NOT NULL DEFAULT 'free', role text NOT NULL DEFAULT 'user', premium_until text,
      manual_premium integer NOT NULL DEFAULT 0, premium_source text, preferences text NOT NULL DEFAULT '{}',
      usage text NOT NULL DEFAULT '{}', created_at text NOT NULL, updated_at text NOT NULL, last_login_at text)`);
    selectUser = async () => db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    createUser = async (id, hash, now) => db.prepare("INSERT INTO users (id,name,email,password_hash,plan,role,created_at,updated_at,admin_role,admin_suspended,admin_totp_enabled,admin_totp_last_counter,admin_backup_hashes) VALUES (?,?,?,?,'free','user',?,?,'super_admin',0,0,-1,'[]')").run(id,name,email,hash,now,now);
    promoteUser = async (id, now) => db.prepare("UPDATE users SET admin_role='super_admin',admin_suspended=0,updated_at=? WHERE id=?").run(now,id);
    resetAdminPassword = async (id, hash, now) => db.prepare("UPDATE users SET password_hash=?,admin_role='super_admin',admin_suspended=0,updated_at=? WHERE id=?").run(hash,now,id);
  }
  try {
    const columns = ["admin_role text", "admin_suspended integer NOT NULL DEFAULT 0", "admin_totp_secret text", "admin_totp_pending text", "admin_totp_enabled integer NOT NULL DEFAULT 0", "admin_totp_last_counter integer NOT NULL DEFAULT -1", "admin_backup_hashes text NOT NULL DEFAULT '[]'"];
    for (const column of columns) {
      try {
        if (env.DATABASE_URL) await db.query(`ALTER TABLE users ADD COLUMN ${column}`);
        else db.exec(`ALTER TABLE users ADD COLUMN ${column}`);
      } catch (error) { if (!/already exists|duplicate column/i.test(error.message)) throw error; }
    }
    const now = new Date().toISOString();
    const existing = await selectUser();
    if (!existing && !hasTwoFactorEncryptionKey) throw new Error("Set ADMIN_2FA_ENCRYPTION_KEY before creating an admin account.");
    if (existing && resetPasswordArg) await resetAdminPassword(existing.id, hashPassword(password), now);
    else if (existing) await promoteUser(existing.id, now);
    else await createUser(`usr_${randomBytes(16).toString("hex")}`, hashPassword(password), now);
    const action = existing && resetPasswordArg ? "Compte admin réactivé et mot de passe renouvelé" : "Super administrateur prêt";
    console.log(`${action} pour ${email}. La 2FA existante, si activée, reste exigée.`);
  } finally {
    if (env.DATABASE_URL) await db.end();
    else db.close();
  }
}

main().catch((error) => {
  console.error(`create-admin: ${error.message}`);
  process.exitCode = 1;
});
