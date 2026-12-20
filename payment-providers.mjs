// Couche de paiement interchangeable.
//
// Un « provider » expose toujours la même interface, quel que soit le service de
// paiement derrière :
//   name, mode ("manual" | "redirect"), isConfigured()
//   createCheckout({ order, product, user, returnUrl, callbackUrl })
//       -> { url, providerRef }                  (mode "redirect")
//       -> { instructions }                      (mode "manual")
//   verifyWebhook({ headers, rawBody })
//       -> { ok, orderId, paid, amount?, providerRef?, error? }
//
// Choix du provider avec la variable PAYMENT_PROVIDER :
//   manual (défaut)  Aucun service externe : la commande est enregistrée et
//                    l'admin la valide à la main dans /admin-licences.
//   http             Service de paiement externe par API HTTP/JSON, configuré
//                    uniquement par variables d'environnement (voir plus bas).
//                    Les noms de champs sont des valeurs courantes : à vérifier
//                    avec la documentation de ton service avant la mise en ligne.
//
// Pour brancher un service qui ne rentre pas dans le mode « http », il suffit
// d'ajouter une fonction create…Provider ici et un cas dans resolvePaymentProvider :
// le reste du site (commandes, licences, activation Premium) ne change pas.

import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_PAID_STATUSES = ["paid", "success", "successful", "completed", "approved", "succeeded"];

function listFromEnv(value, fallback) {
  const items = String(value || "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  return items.length ? items : fallback;
}

function safeEqualText(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

export function computeWebhookSignature(secret, rawBody) {
  return createHmac("sha256", String(secret)).update(rawBody).digest("hex");
}

// Vérifie une signature HMAC-SHA256 hexadécimale (avec ou sans préfixe "sha256=").
export function verifyHmacSignature(secret, rawBody, providedSignature) {
  if (!secret || !providedSignature) return false;
  const provided = String(providedSignature).trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  return safeEqualText(computeWebhookSignature(secret, rawBody), provided);
}

// Lien d'aide unique (WhatsApp) : PAYMENT_SUPPORT_URL, sinon PAYMENT_MANUAL_CONTACT, sinon ce défaut.
export function resolveSupportUrl(env = {}) {
  const url = String(env.PAYMENT_SUPPORT_URL || env.PAYMENT_MANUAL_CONTACT || "https://wa.me/2290197961067").trim();
  return /^https:\/\//i.test(url) ? url : "";
}

function createManualProvider(env) {
  const contact = resolveSupportUrl(env);
  return {
    name: "manual",
    mode: "manual",
    isConfigured: () => true,
    async createCheckout({ order, product }) {
      return {
        instructions: `Commande ${order.id} enregistrée pour « ${product.label} ». Envoie ta preuve de paiement avec ce numéro de commande sur ${contact} : l'accès est activé dès validation.`,
        contact,
      };
    },
    async verifyWebhook() {
      return { ok: false, error: "webhook_not_supported" };
    },
  };
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function createWebhookVerifier({ webhookSecret, webhookToken = "", signatureHeader, paidStatuses, tolerantWebhook = false }) {
  return async function verifyWebhook({ headers = {}, rawBody = "", query = null }) {
    if (!webhookSecret && !webhookToken) return { ok: false, error: "payment_provider_not_configured" };
    if (webhookToken) {
      const provided = String(query?.get?.("k") || "");
      if (!provided || !safeEqualText(provided, webhookToken)) return { ok: false, error: "invalid_token" };
    }
    if (webhookSecret) {
      const signature = headers[signatureHeader];
      if (!verifyHmacSignature(webhookSecret, rawBody, Array.isArray(signature) ? signature[0] : signature)) {
        return { ok: false, error: "invalid_signature" };
      }
    }
    let body;
    try { body = JSON.parse(rawBody); } catch { return { ok: false, error: "invalid_json" }; }
    const orderMatch = tolerantWebhook ? rawBody.match(/\bord_[0-9a-f]{16}\b/) : null;
    const orderId = firstString(
      body.reference, body.metadata?.order_id, body.data?.reference, body.data?.metadata?.order_id, body.order_id,
      orderMatch?.[0],
    );
    const status = firstString(
      body.status, body.data?.status, body.event,
      tolerantWebhook ? deepFind(body, ["status", "state", "payment_status", "transaction_status"]) : "",
    ).toLowerCase();
    const rawAmount = body.amount ?? body.data?.amount ?? (tolerantWebhook ? deepFind(body, ["amount", "montant", "total"]) : undefined);
    const amount = rawAmount === undefined || rawAmount === null || rawAmount === "" ? null : Number(rawAmount);
    const currency = firstString(body.currency, body.data?.currency,
      tolerantWebhook ? deepFind(body, ["currency", "devise"]) : "").toUpperCase() || null;
    const product = firstString(body.product, body.metadata?.product, body.data?.product, body.data?.metadata?.product,
      tolerantWebhook ? deepFind(body, ["product", "product_id", "productId"]) : "") || null;
    return {
      ok: Boolean(orderId), error: orderId ? undefined : "missing_reference", orderId,
      paid: paidStatuses.includes(status), amount: Number.isFinite(amount) ? amount : null,
      amountProvided: rawAmount !== undefined && rawAmount !== null && rawAmount !== "",
      currency, product,
      providerRef: firstString(body.id, body.transaction_id, body.data?.id, body.data?.transaction_id,
        tolerantWebhook ? deepFind(body, ["transaction_id", "transactionId", "id"]) : ""),
    };
  };
}

// Cherche dans un JSON (même imbriqué) la première valeur d'une des clés données.
function deepFind(value, keys, depth = 0) {
  if (!value || typeof value !== "object" || depth > 5) return undefined;
  for (const key of keys) {
    const found = value[key];
    if (found !== undefined && found !== null && typeof found !== "object" && found !== "") return found;
  }
  for (const child of Object.values(value)) {
    const found = deepFind(child, keys, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function createHttpProvider(env, { name = "http", extraHeaders = {}, webhookToken = "", tolerantWebhook = false } = {}) {
  const baseUrl = String(env.PAYMENT_API_BASE_URL || "").trim().replace(/\/+$/, "");
  const apiKey = String(env.PAYMENT_API_KEY || "").trim();
  const createPath = String(env.PAYMENT_CREATE_PATH || "/checkout").trim();
  const authHeader = String(env.PAYMENT_AUTH_HEADER || "Authorization").trim();
  const authScheme = env.PAYMENT_AUTH_SCHEME === undefined ? "Bearer" : String(env.PAYMENT_AUTH_SCHEME).trim();
  const webhookSecret = String(env.PAYMENT_WEBHOOK_SECRET || "").trim();
  const signatureHeader = String(env.PAYMENT_WEBHOOK_SIGNATURE_HEADER || "x-signature").trim().toLowerCase();
  const paidStatuses = listFromEnv(env.PAYMENT_PAID_STATUSES, DEFAULT_PAID_STATUSES);
  const timeoutMs = Math.max(2000, Math.min(60_000, Number(env.PAYMENT_TIMEOUT_MS) || 15_000));
  const verifyWebhook = createWebhookVerifier({ webhookSecret, signatureHeader, paidStatuses, webhookToken, tolerantWebhook });

  const configured = Boolean(/^https:\/\//i.test(baseUrl) && apiKey && (webhookSecret || webhookToken));

  return {
    name,
    mode: "redirect",
    isConfigured: () => configured,
    async createCheckout({ order, product, user, returnUrl, callbackUrl }) {
      if (!configured) throw new Error("payment_provider_not_configured");
      const payload = {
        amount: order.amount,
        currency: order.currency,
        reference: order.id,
        description: product.label,
        customer_email: user?.email || "",
        customer_name: user?.name || "",
        return_url: returnUrl,
        callback_url: callbackUrl,
        metadata: { order_id: order.id, product: order.product },
      };
      const headers = { "Content-Type": "application/json", Accept: "application/json" };
      Object.assign(headers, extraHeaders);
      headers[authHeader] = authScheme ? `${authScheme} ${apiKey}` : apiKey;
      const response = await fetch(`${baseUrl}${createPath.startsWith("/") ? "" : "/"}${createPath}`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }
      if (!response.ok) throw new Error(`payment_provider_http_${response.status}`);
      const url = firstString(
        data.checkout_url, data.payment_url, data.url, data.link, data.redirect_url,
        data.data?.checkout_url, data.data?.payment_url, data.data?.url, data.data?.link,
      );
      if (!/^https:\/\//i.test(url)) throw new Error("payment_provider_no_checkout_url");
      const providerRef = firstString(data.id, data.reference, data.transaction_id, data.data?.id, data.data?.transaction_id);
      return { url, providerRef };
    },
    verifyWebhook,
  };
}

// iKeePay : même mécanique que le mode « http », alimentée par les variables IKEEPAY_*.
//   IKEEPAY_SECRET_KEY   clé secrète (envoyée à l'API, sert aussi à vérifier le webhook)
//   IKEEPAY_PUBLIC_KEY   clé publique (envoyée en en-tête IKEEPAY_PUBLIC_KEY_HEADER)
//   IKEEPAY_API_BASE_URL adresse de l'API iKeePay (https://…) : obligatoire
//   IKEEPAY_WEBHOOK_TOKEN jeton secret (long, aléatoire) ajouté à l'adresse du webhook : …/api/payments/webhook?k=JETON
// Facultatives, à ajuster d'après la doc iKeePay : IKEEPAY_CREATE_PATH, IKEEPAY_AUTH_HEADER,
// IKEEPAY_AUTH_SCHEME, IKEEPAY_PUBLIC_KEY_HEADER, IKEEPAY_WEBHOOK_SECRET,
// IKEEPAY_WEBHOOK_SIGNATURE_HEADER, IKEEPAY_PAID_STATUSES, IKEEPAY_TIMEOUT_MS.
function createIkeepayProvider(env) {
  const pick = (key) => (env[`IKEEPAY_${key}`] === undefined ? undefined : env[`IKEEPAY_${key}`]);
  const mapped = {
    PAYMENT_API_BASE_URL: pick("API_BASE_URL"),
    PAYMENT_API_KEY: pick("SECRET_KEY"),
    PAYMENT_WEBHOOK_SECRET: pick("WEBHOOK_SECRET") || "",
    PAYMENT_CREATE_PATH: pick("CREATE_PATH"),
    PAYMENT_AUTH_HEADER: pick("AUTH_HEADER"),
    PAYMENT_AUTH_SCHEME: pick("AUTH_SCHEME"),
    PAYMENT_WEBHOOK_SIGNATURE_HEADER: pick("WEBHOOK_SIGNATURE_HEADER"),
    PAYMENT_PAID_STATUSES: pick("PAID_STATUSES"),
    PAYMENT_TIMEOUT_MS: pick("TIMEOUT_MS"),
  };
  const publicKey = String(pick("PUBLIC_KEY") || "").trim();
  const publicHeader = String(pick("PUBLIC_KEY_HEADER") || "X-Public-Key").trim();
  return createHttpProvider(mapped, {
    name: "ikeepay",
    extraHeaders: publicKey ? { [publicHeader]: publicKey } : {},
    webhookToken: String(pick("WEBHOOK_TOKEN") || "").trim(),
    tolerantWebhook: true,
  });
}

export function resolvePaymentProvider(env = {}) {
  const name = String(env.PAYMENT_PROVIDER || "manual").trim().toLowerCase();
  if (name === "ikeepay_inline") {
    const publicKey = String(env.IKEEPAY_PUBLIC_KEY || "").trim();
    const configured = Boolean(publicKey && publicKey.length <= 512 && !/[\u0000-\u0020\u007f]/.test(publicKey));
    const webhookSecret = String(env.IKEEPAY_WEBHOOK_SECRET || "").trim();
    const webhookToken = String(env.IKEEPAY_WEBHOOK_TOKEN || "").trim();
    const signatureHeader = String(env.IKEEPAY_WEBHOOK_SIGNATURE_HEADER || "x-signature").trim().toLowerCase();
    const paidStatuses = listFromEnv(env.IKEEPAY_PAID_STATUSES, DEFAULT_PAID_STATUSES);
    const verifyWebhook = createWebhookVerifier({ webhookSecret, webhookToken, signatureHeader, paidStatuses, tolerantWebhook: true });
    return {
      name, mode: "inline", publicKey, isConfigured: () => configured,
      async createCheckout({ order, user, returnUrl }) {
        const amount = Number(order.amount);
        if (String(order.currency).toUpperCase() !== "USD" || !Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) {
          throw new Error("ikeepay_inline_requires_usd_cents");
        }
        const params = new URLSearchParams({
          pk: publicKey, amount: amount.toFixed(2), currency: "USD", order_id: order.id,
          email: String(user?.email || ""), redirect_url: returnUrl,
        });
        return { url: `https://ikeepay.com/checkout/v1/inline?${params}` };
      },
      async verifyTransaction() { return { enabled: false, verified: false }; },
      verifyWebhook,
    };
  }
  if (name === "ikeepay") return createIkeepayProvider(env);
  if (name === "http") return createHttpProvider(env);
  return createManualProvider(env);
}
