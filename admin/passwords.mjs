import { pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";

export const PASSWORD_ITERATIONS = 600_000;

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const hash = pbkdf2Sync(String(password), salt, PASSWORD_ITERATIONS, 32, "sha256").toString("hex");
  return `pbkdf2_sha256$${PASSWORD_ITERATIONS}$${salt}$${hash}`;
}

export function verifyPassword(password, stored = "") {
  const [algo, iterationsText, salt, hash] = String(stored).split("$");
  const iterations = Number(iterationsText);
  if (algo !== "pbkdf2_sha256" || !Number.isInteger(iterations) || iterations < 1 || iterations > 2_000_000 || !/^[a-f0-9]{32}$/i.test(salt || "") || !/^[a-f0-9]{64}$/i.test(hash || "")) return false;
  const computed = pbkdf2Sync(String(password), salt, iterations, 32, "sha256");
  const expected = Buffer.from(hash, "hex");
  return expected.length === computed.length && timingSafeEqual(expected, computed);
}

export function passwordNeedsRehash(stored = "") {
  const [algo, iterations] = String(stored).split("$");
  return algo !== "pbkdf2_sha256" || Number(iterations) < PASSWORD_ITERATIONS;
}
