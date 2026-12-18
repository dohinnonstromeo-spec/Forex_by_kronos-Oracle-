import { pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

const PASSWORD_HASH_ITERATIONS = 600000;
const PASSWORD_HASH_BYTES = 32;

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = pbkdf2Sync(password, salt, PASSWORD_HASH_ITERATIONS, PASSWORD_HASH_BYTES, "sha256").toString("hex");
  return `pbkdf2_sha256$${PASSWORD_HASH_ITERATIONS}$${salt}$${hash}`;
}

export function verifyPassword(password, stored = "") {
  const [algo, iterations, salt, hash] = String(stored).split("$");
  if (algo !== "pbkdf2_sha256" || !iterations || !salt || !hash) return false;
  const computed = pbkdf2Sync(password, salt, Number(iterations), PASSWORD_HASH_BYTES, "sha256");
  const expected = Buffer.from(hash, "hex");
  return expected.length === computed.length && timingSafeEqual(expected, computed);
}

export function sessionHash(token) {
  return pbkdf2Sync(String(token), "oracle_forex_session", 40000, 32, "sha256").toString("hex");
}

export function resetTokenHash(token) {
  return pbkdf2Sync(String(token), "oracle_forex_reset", 40000, 32, "sha256").toString("hex");
}
