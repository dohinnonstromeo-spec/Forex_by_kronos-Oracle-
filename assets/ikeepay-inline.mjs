const IKEEPAY_ORIGIN = "https://ikeepay.com";
const IKEEPAY_PATH = "/checkout/v1/inline";

export function validateIkeepayCheckoutUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  if (url.origin !== IKEEPAY_ORIGIN || url.pathname !== IKEEPAY_PATH) return null;
  return url;
}

export function redactIkeepayCheckoutUrl(url) {
  return {
    origin: url.origin,
    path: url.pathname,
    query: [...url.searchParams.keys()].map((name) => `${name}=<redacted>`),
  };
}

export function describeIkeepayMessage(event, frameWindow) {
  let url;
  try { url = new URL(event.origin); } catch { return { trusted: false, type: "invalid-origin" }; }
  const trustedOrigin = url.protocol === "https:" && (url.hostname === "ikeepay.com" || url.hostname.endsWith(".ikeepay.com"));
  const sourceMatches = event.source === frameWindow;
  const shape = typeof event.data === "string" ? "string" : (event.data && typeof event.data === "object" ? "object" : typeof event.data);
  const keys = shape === "object" ? Object.keys(event.data).slice(0, 12) : [];
  const safeField = (value) => {
    if (value == null) return null;
    if (typeof value !== "string" || !/^[a-z][a-z0-9_.-]{0,39}$/i.test(value) || /(?:pk|sk|tok|key|token|secret)[_-]/i.test(value)) return `[redacted:${typeof value}]`;
    return value;
  };
  const fields = shape === "object" ? {
    type: safeField(event.data.type),
    event: safeField(event.data.event),
    status: safeField(event.data.status),
  } : { type: shape === "string" ? safeField(event.data) : null, event: null, status: null };
  const rawType = typeof event.data === "string" ? event.data : event.data?.type ?? event.data?.event;
  const type = ["ikeepay-close", "ikeepay-success"].includes(rawType)
    ? rawType : "unknown";
  return { trusted: trustedOrigin && sourceMatches, origin: event.origin, sourceMatches, shape, keys, fields, type };
}

export function inlineCheckoutMessage(kind, ref) {
  const reference = ref ? `Référence de commande : ${ref}.` : "Aucune référence de commande n'a été créée.";
  if (kind === "user-close" || kind === "provider-close") return `Fenêtre de paiement fermée. Aucun paiement n'est confirmé. ${reference} Tu peux reprendre le paiement.`;
  if (kind === "network-error") return `Le formulaire iKeePay n'a pas pu se charger. Vérifie ta connexion puis réessaie. ${reference}`;
  if (kind === "http-error") return `Le service de paiement n'a pas accepté la demande. Réessaie plus tard ou contacte le support. ${reference}`;
  if (kind === "session-expired") return `Ta session a expiré. Reconnecte-toi pour reprendre la commande. ${reference}`;
  if (kind === "configuration-error") return `Le paiement est momentanément indisponible. Contacte le support. ${reference}`;
  return `iKeePay est momentanément indisponible. Réessaie plus tard. ${reference}`;
}

export function checkoutFailureKind(status) {
  if (status === 0) return "network-error";
  if (status === 401) return "session-expired";
  if (status === 503) return "configuration-error";
  return "http-error";
}

export function classifyIframeLoad(loadCount) {
  return loadCount === 1 ? "loaded" : "additional-load";
}
