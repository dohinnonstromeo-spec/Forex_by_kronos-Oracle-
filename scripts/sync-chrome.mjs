// Menu et pied de page partagés : une seule source, recopiée dans chaque page.
//
// Les modèles sont dans scripts/chrome/. Chaque page contient des repères
//   <!-- @chrome:nav:start --> ... <!-- @chrome:nav:end -->
// et ce script réécrit ce qui se trouve entre les repères. Les pages restent des
// fichiers HTML complets (cache, SEO et tests inchangés) : il n'y a ni build ni
// insertion côté serveur.
//
//   npm run chrome          réécrit les pages à partir des modèles
//   npm run chrome:check    échoue si une page n'est pas à jour (utilisé par npm test)
//
// Pour changer le menu ou le pied de page : modifier le modèle dans scripts/chrome/,
// puis lancer `npm run chrome`. Ne pas modifier à la main ce qui est entre les repères.

import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const CHROME_DIR = fileURLToPath(new URL("./chrome/", import.meta.url));

const COPYRIGHT = {
  global: {
    key: "global.footer.copyright_lite",
    text: "© 2026 Oracle Forex · Analyses IA éducatives",
  },
  legal: {
    key: "legal.footer.copyright",
    text: "© 2026 Oracle Forex · Outils éducatifs · Aucun conseil financier",
  },
};

// nav    : "site" | "admin" -> région « nav » (le <nav> complet)
// links  : région « links » seule (accueil, qui garde son propre en-tête)
// extras : éléments propres à une page, ajoutés à la fin du menu (scripts/chrome/<nom>.html)
// pageLinks : liens propres à une page, insérés après « Signaux »
// footer : "site" | "admin" ; copyright : "global" (défaut) | "legal"
export const PAGES = {
  "index.html": { links: true, pageLinks: "home-page-links", footer: "site" },
  "analyse.html": { nav: "site", footer: "site" },
  "dashboard.html": { nav: "site", extras: "dashboard-nav-extras", footer: "site" },
  "paiement.html": { nav: "site", footer: "site" },
  "indicateur-smc.html": { nav: "site", footer: "site" },
  "login.html": { nav: "site", footer: "site" },
  "signup.html": { nav: "site", footer: "site" },
  "forgot-password.html": { nav: "site", footer: "site" },
  "reset-password.html": { nav: "site", footer: "site" },
  "legal.html": { nav: "site", footer: "site", copyright: "legal" },
  "404.html": { nav: "site", footer: "site", copyright: "legal" },
  "premium-admin.html": { nav: "admin", footer: "admin" },
  "admin-contenu.html": { nav: "admin", footer: "admin" },
  "admin-health.html": { nav: "admin", footer: "admin" },
  "admin-licences.html": { nav: "admin", footer: "admin" },
};

const trimEnd = (text) => text.replace(/\s+$/, "");

async function readPart(name) {
  // Les modèles peuvent être en fins de ligne Windows (CRLF) : on travaille toujours en LF.
  return trimEnd((await readFile(`${CHROME_DIR}${name}.html`, "utf8")).replace(/\r\n/g, "\n"));
}

// Remplace chaque {{variable}} ; une variable seule sur sa ligne reprend
// l'indentation de cette ligne, et la ligne disparaît si la valeur est vide.
export function render(template, vars) {
  const lines = template.split("\n").flatMap((line) => {
    const alone = line.match(/^(\s*)\{\{(\w+)\}\}\s*$/);
    if (alone) {
      const [, indent, name] = alone;
      if (!(name in vars)) throw new Error(`Variable inconnue : {{${name}}}`);
      const value = vars[name];
      return value === "" ? [] : value.split("\n").map((part) => (part ? indent + part : part));
    }
    return [line.replace(/\{\{(\w+)\}\}/g, (_, name) => {
      if (!(name in vars)) throw new Error(`Variable inconnue : {{${name}}}`);
      return vars[name];
    })];
  });
  return lines.join("\n");
}

const NOTICE = "généré par scripts/sync-chrome.mjs : ne pas modifier à la main";

export function replaceRegion(html, name, content, file = "page") {
  const pattern = new RegExp(
    `^([ \\t]*)<!-- @chrome:${name}:start[^\\n]*-->[ \\t]*\\r?\\n[\\s\\S]*?^[ \\t]*<!-- @chrome:${name}:end -->`,
    "m",
  );
  const match = html.match(pattern);
  if (!match) throw new Error(`${file} : repères @chrome:${name} introuvables`);
  const indent = match[1];
  const body = content.split("\n").map((line) => (line ? indent + line : line)).join("\n");
  const block = `${indent}<!-- @chrome:${name}:start (${NOTICE}) -->\n${body}\n${indent}<!-- @chrome:${name}:end -->`;
  return html.slice(0, match.index) + block + html.slice(match.index + match[0].length);
}

export async function buildPage(file, source) {
  const config = PAGES[file];
  if (!config) throw new Error(`Page non configurée : ${file}`);
  // Une page en CRLF (Windows, autocrlf) est traitée en LF puis rendue avec ses propres
  // fins de ligne : sans cela, la vérification échouerait sur toutes les pages.
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  let html = source.replace(/\r\n/g, "\n");

  const pageLinks = config.pageLinks ? await readPart(config.pageLinks) : "";
  const links = render(await readPart("site-links"), { pageLinks });

  if (config.links) html = replaceRegion(html, "links", links, file);
  if (config.nav === "site") {
    const extras = config.extras ? await readPart(config.extras) : "";
    html = replaceRegion(html, "nav", render(await readPart("site-nav"), { links, extras }), file);
  }
  if (config.nav === "admin") html = replaceRegion(html, "nav", await readPart("admin-nav"), file);

  if (config.footer === "site") {
    const copyright = COPYRIGHT[config.copyright || "global"];
    html = replaceRegion(html, "footer", render(await readPart("footer"), { copyrightKey: copyright.key, copyrightText: copyright.text }), file);
  }
  if (config.footer === "admin") html = replaceRegion(html, "footer", await readPart("footer-admin"), file);
  return eol === "\n" ? html : html.replace(/\n/g, eol);
}

export async function syncAll({ write }) {
  const outdated = [];
  for (const file of Object.keys(PAGES)) {
    const path = `${ROOT}${file}`;
    const current = await readFile(path, "utf8");
    const next = await buildPage(file, current);
    if (next !== current) {
      outdated.push(file);
      if (write) await writeFile(path, next);
    }
  }
  return outdated;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes("--check");
  try {
    const outdated = await syncAll({ write: !check });
    if (check) {
      if (outdated.length) {
        console.error(`Menu/pied de page à resynchroniser dans : ${outdated.join(", ")}\nLance : npm run chrome`);
        process.exit(1);
      }
      console.log("PASS - menu et pied de page à jour dans toutes les pages");
    } else {
      console.log(outdated.length ? `Mis à jour : ${outdated.join(", ")}` : "Déjà à jour.");
    }
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
