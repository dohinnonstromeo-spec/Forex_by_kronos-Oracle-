export function robotOpeningBlockReason({ paused, source = null, brokerSlot = null, account = null, now = Date.now() }) {
  if (paused) return "trading_paused";
  if (brokerSlot === "live" && !Number(account?.live_trading_authorized)) return "live_trading_not_authorized";
  if (source === "auto_signal") {
    const expiry = Date.parse(account?.approved_until || "");
    if (account?.approval_status !== "approved" || !Number.isFinite(expiry) || expiry <= now || Number(account?.user_paused)) return "auto_trade_not_authorized";
  }
  if (source === "auto_scalp" && (!Number(account?.scalp_enabled) || !Number(account?.user_scalp_enabled) || Number(account?.user_paused))) return "auto_trade_not_authorized";
  return null;
}

export function publicLastBrokerError(status, at) {
  const value = String(status || "").trim();
  if (!value || /^(ok|connected|success)$/i.test(value)) return null;
  let message = "La connexion au broker a échoué.";
  if (/401|403|unauthor|forbidden|auth/i.test(value)) message = "Le broker a refusé l’authentification. Vérifie le jeton et l’identifiant du compte.";
  else if (/504|timeout|timed out/i.test(value)) message = "Le broker met trop de temps à répondre.";
  return { message, at: typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : null };
}

export async function consumeRobotAdminAttempt({ req, admin, incrementRateLimitEntry, fingerprint }) {
  const write = !["GET", "HEAD", "OPTIONS"].includes(String(req.method || "GET").toUpperCase());
  const kind = write ? "admin-robot-write" : "admin-robot-read";
  const windowMs = 60_000;
  const actor = String(admin?.user?.id || admin?.user?.email || admin?.via || "admin").slice(0, 160);
  const entry = await incrementRateLimitEntry(kind, `${fingerprint(req)}:${actor}`, windowMs);
  const max = write ? 30 : 120;
  return { ok: entry.count <= max, retryAfterSeconds: Math.max(1, Math.ceil((entry.firstAttemptAt + windowMs - Date.now()) / 1000)) };
}
