// Licences MT5 d'Advanced SMC Suite : validation, génération du fichier de
// configuration et test d'expiration. Fonctions pures (aucun accès base de
// données) pour pouvoir les tester sans lancer le serveur.

export const LICENCE_STATUSES = ["draft", "delivered", "disabled"];

const WHATSAPP_PATTERN = /^[+0-9 ()-]{8,25}$/;
const ACCOUNT_PATTERN = /^\d{1,15}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function isValidIsoDate(value) {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseAccount(value) {
  if (value === null || value === undefined || value === "") return { ok: true, value: null };
  const text = String(value).trim();
  if (!ACCOUNT_PATTERN.test(text) || Number(text) <= 0) return { ok: false, value: null };
  // On stocke le numéro sans zéros de tête pour comparer deux comptes de façon fiable.
  return { ok: true, value: String(Number(text)) };
}

// Valide les données d'une licence. Une licence créée automatiquement après un
// paiement n'a pas encore de comptes ni de date : `requireDelivery: false`
// accepte ce brouillon, `true` exige tout ce qu'il faut pour livrer le fichier.
export function validateLicenceInput(input = {}, { requireDelivery = false } = {}) {
  const errors = {};
  const customerName = cleanText(input.customerName);
  if (customerName.length < 2 || customerName.length > 100) {
    errors.customerName = "Indique le nom du client (2 à 100 caractères).";
  }

  const whatsapp = cleanText(input.whatsapp);
  if (whatsapp && !WHATSAPP_PATTERN.test(whatsapp)) {
    errors.whatsapp = "Indique un numéro WhatsApp valide.";
  } else if (!whatsapp && requireDelivery) {
    errors.whatsapp = "Indique un numéro WhatsApp valide.";
  }

  const account1 = parseAccount(input.account1);
  const account2 = parseAccount(input.account2);
  if (!account1.ok) errors.account1 = "Le numéro de compte doit être un nombre entier positif.";
  if (!account2.ok) errors.account2 = "Le numéro de compte doit être un nombre entier positif.";
  if (account1.ok && account2.ok && account1.value && account1.value === account2.value) {
    errors.account2 = "Les deux comptes MT5 doivent être différents.";
  }
  if (account1.ok && !account1.value && account2.ok && account2.value) {
    errors.account1 = "Renseigne le premier compte avant le second.";
  }

  const expiresOn = cleanText(input.expiresOn);
  if (expiresOn && !isValidIsoDate(expiresOn)) {
    errors.expiresOn = "Choisis une date d'expiration valide (AAAA-MM-JJ).";
  }

  const status = cleanText(input.status) || "draft";
  if (!LICENCE_STATUSES.includes(status)) errors.status = "Statut de licence inconnu.";

  if (requireDelivery || status === "delivered") {
    if (account1.ok && !account1.value) errors.account1 = "Au moins un compte MT5 est nécessaire.";
    if (!expiresOn) errors.expiresOn = "La date d'expiration est obligatoire.";
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      customerName,
      whatsapp,
      account1: account1.value,
      account2: account2.value,
      expiresOn: expiresOn || null,
      status,
    },
  };
}

// Contenu du fichier .mqh à placer à côté d'Advanced_SMC_Suite.mq5 avant la
// compilation de l'EX5 du client. Les valeurs ont déjà été validées ci-dessus :
// seuls des chiffres et une date AAAA-MM-JJ peuvent arriver ici.
export function buildLicenceConfig(licence) {
  const account1 = String(licence?.account_1 ?? "");
  const account2 = String(licence?.account_2 ?? "");
  const expiresOn = String(licence?.expires_on ?? "");
  if (!ACCOUNT_PATTERN.test(account1)) throw new Error("licence_account_missing");
  if (account2 && !ACCOUNT_PATTERN.test(account2)) throw new Error("licence_account_invalid");
  if (!isValidIsoDate(expiresOn)) throw new Error("licence_expiry_missing");
  return [
    "// Advanced SMC Suite — Configuration de licence client",
    "// Fichier à placer avec Advanced_SMC_Suite.mq5 avant compilation.",
    "#ifndef VTA_LICENCE_CONFIG_MQH",
    "#define VTA_LICENCE_CONFIG_MQH",
    `#define LICENSE_ACCOUNT_1 ${account1}`,
    `#define LICENSE_ACCOUNT_2 ${account2 || "0"}`,
    `#define LICENSE_EXPIRY_DATE "${expiresOn.replaceAll("-", ".")}"`,
    "#endif",
    "",
  ].join("\n");
}

export function isLicenceExpired(expiresOn, at = new Date()) {
  if (!isValidIsoDate(expiresOn)) return false;
  return expiresOn < at.toISOString().slice(0, 10);
}

// Nom de fichier sûr pour le téléchargement (lettres, chiffres, tiret).
export function licenceConfigFilename(licence) {
  const id = String(licence?.id || "licence").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "licence";
  return `licence-${id}.mqh`;
}
