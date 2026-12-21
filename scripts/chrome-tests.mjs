// Tests du menu et du pied de page partagés (scripts/sync-chrome.mjs).
// Lancer : node --test scripts/chrome-tests.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { PAGES, buildPage, render, replaceRegion, syncAll } from "./sync-chrome.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");
const sitePages = Object.entries(PAGES).filter(([, config]) => config.nav === "site" || config.links);
const adminPages = Object.entries(PAGES).filter(([, config]) => config.nav === "admin");

test("toutes les pages sont à jour avec les modèles", async () => {
  assert.deepEqual(await syncAll({ write: false }), []);
});

test("pages en fins de ligne Windows (CRLF) : toujours à jour, et le CRLF est conservé", async () => {
  for (const file of Object.keys(PAGES)) {
    const source = (await read(file)).replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
    const built = await buildPage(file, source);
    assert.equal(built, source, `${file} (CRLF) devrait être à jour`);
  }
});

test("render : variable vide supprime la ligne, indentation reprise, variable inconnue refusée", () => {
  assert.equal(render("a\n  {{x}}\nb", { x: "" }), "a\nb");
  assert.equal(render("<div>\n  {{x}}\n</div>", { x: "1\n2" }), "<div>\n  1\n  2\n</div>");
  assert.equal(render("k={{x}}", { x: "v" }), "k=v");
  assert.throws(() => render("{{inconnue}}", {}), /inconnue/);
});

test("replaceRegion : remplace seulement l'intérieur des repères, refuse l'absence de repères", () => {
  const page = "<body>\n  <!-- @chrome:nav:start (x) -->\n  ancien\n  <!-- @chrome:nav:end -->\n<p>reste</p>\n</body>";
  const out = replaceRegion(page, "nav", "<nav>\n  nouveau\n</nav>");
  assert.match(out, /<nav>\n {4}nouveau\n {2}<\/nav>/);
  assert.ok(out.includes("<p>reste</p>") && !out.includes("ancien"));
  assert.throws(() => replaceRegion("<body></body>", "nav", "x", "p.html"), /p\.html/);
});

test("pages publiques : les liens pilotés par auth.js et le CMS sont présents", async () => {
  for (const [file] of sitePages) {
    const html = await read(file);
    for (const hook of ["data-nav-login", "data-nav-dashboard", "data-nav-pricing", "data-nav-signup", "data-cta-trial"]) {
      assert.ok(html.includes(hook), `${file} : ${hook} manquant`);
    }
    for (const key of ["global.cta.trial", "global.nav.login", "global.nav.dashboard", "global.footer.disclaimer"]) {
      assert.ok(html.includes(`data-cms="${key}"`), `${file} : clé CMS ${key} manquante`);
    }
  }
});

test("pages publiques : auth.js est chargé (sinon « Connexion » resterait affiché aux membres)", async () => {
  for (const [file] of sitePages) {
    assert.match(await read(file), /src="\/assets\/auth\.js(?:\?[^\"]*)?"/, `${file} ne charge pas auth.js`);
  }
});

test("pied de page : clé CMS de copyright selon la page", async () => {
  for (const [file, config] of Object.entries(PAGES).filter(([, c]) => c.footer === "site")) {
    const html = await read(file);
    const expected = config.copyright === "legal" ? "legal.footer.copyright" : "global.footer.copyright_lite";
    assert.ok(html.includes(`data-cms="${expected}"`), `${file} : clé ${expected} manquante`);
  }
});

test("tableau de bord : cloche de notifications et déconnexion conservées", async () => {
  const html = await read("dashboard.html");
  for (const hook of ["data-notif-wrap", "data-notif-bell", "data-notif-panel", "data-push-test", "data-logout"]) {
    assert.ok(html.includes(hook), `dashboard.html : ${hook} manquant`);
  }
  assert.equal((html.match(/data-logout/g) || []).length, 1);
});

test("accueil : liens propres à l'accueil et en-tête conservés", async () => {
  const html = await read("index.html");
  for (const anchor of ['href="/#intelligence"', 'href="/#news"', 'href="/#faq"']) assert.ok(html.includes(anchor), anchor);
  assert.ok(html.includes('class="home-header"') && html.includes('class="home-nav"'));
  for (const id of ["signaux", "intelligence", "news", "pricing", "faq"]) {
    assert.ok(html.includes(`id="${id}"`), `l'accueil n'a plus de section #${id}`);
  }
});

test("pages d'administration : menu d'administration, pas de lien membre", async () => {
  for (const [file] of adminPages) {
    const html = await read(file);
    assert.ok(html.includes('href="/command-center/"'), file);
    assert.ok(!/href="\/(?:premium-admin|admin-premium|admin-contenu|admin-licences|admin-health)"/.test(html), file);
    assert.ok(!html.includes("data-nav-login"), `${file} ne doit pas avoir le menu public`);
  }
});

test("chaque lien du menu partagé mène à une page ou une route qui existe", async () => {
  const server = await read("server.mjs");
  const parts = ["site-links", "home-page-links", "admin-nav", "footer"];
  for (const name of parts) {
    const html = await read(`scripts/chrome/${name}.html`);
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      if (href.startsWith("mailto:")) continue;
      const path = href.split("#")[0] || "/";
      if (path === "/") continue;
      const asFile = path.endsWith(".html") && (await read(path.slice(1)).then(() => true, () => false));
      const asRoute = server.includes(`"${path}":`) || path === "/command-center/";
      assert.ok(asFile || asRoute, `${name} : le lien ${href} ne mène nulle part`);
    }
  }
});

test("chaque ancre du menu existe sur l'accueil", async () => {
  const home = await read("index.html");
  for (const name of ["site-links", "home-page-links"]) {
    const html = await read(`scripts/chrome/${name}.html`);
    for (const [, id] of html.matchAll(/href="\/#([^"]+)"/g)) {
      assert.ok(home.includes(`id="${id}"`), `${name} : l'ancre #${id} n'existe pas sur l'accueil`);
    }
  }
});

test("couche de design Viceinté : chaque page charge la feuille de style, le script et le logo", async () => {
  for (const file of Object.keys(PAGES)) {
    const html = await readFile(new URL(file, root), "utf8");
    assert.match(html, /\/assets\/viceinte-design\.css/, `${file} : feuille de style absente`);
    assert.match(html, /\/assets\/viceinte-ui\.js/, `${file} : script absent`);
    assert.match(html, /class="[^"]*vx-brand/, `${file} : logo Viceinté absent`);
  }
});

test("connexion admin : 2FA différée, mot de passe affichable et récupération accessible", async () => {
  const [html, css, js] = await Promise.all([
    read("admin/login.html"), read("admin/ui/login.css"), read("admin/ui/login.js"),
  ]);
  assert.match(html, /id="admin-code-wrap" hidden/);
  assert.match(css, /#admin-code-wrap\[hidden\][^{]*\{display:none!important\}/);
  assert.match(js, /result\.requiresTwoFactor/);
  assert.match(js, /codeWrap\.hidden = false/);
  assert.match(html, /id="admin-password-toggle"/);
  assert.match(js, /password\.type = visible \? "text" : "password"/);
  assert.match(html, /href="\/forgot-password"/);
});

test("paiement SMC : le CTA principal démarre le checkout iKeePay", async () => {
  const [html, js] = await Promise.all([read("indicateur-smc.html"), read("assets/payments.js")]);
  assert.match(html, /<button[^>]*data-checkout-product="smc_license"[^>]*data-checkout-label="Payer maintenant"/);
  assert.match(html, /data-ikeepay-modal-root/);
  assert.doesNotMatch(html, /data-checkout-whatsapp|Tu la reçois aussi sur WhatsApp/);
  assert.match(html, /payments\.js\?v=\d{8}-\d+/);
  assert.match(js, /data\.mode === "inline"[\s\S]*openInlineCheckout/);
  assert.match(js, /pendingCheckoutProduct/);
});

test("favicon VICEINTE remplace le fallback historique O", async () => {
  const [server, icon, manifest] = await Promise.all([read("server.mjs"), read("favicon.svg"), read("manifest.json")]);
  assert.match(server, /favicon\.svg\?v=20261219-2/);
  assert.match(server, /isLegacyLettermark/);
  assert.match(icon, /<svg[^>]*viewBox="0 0 64 64"/);
  assert.match(manifest, /favicon\.svg\?v=20261219-2/);
  assert.doesNotMatch(manifest, /icon-192\.png|icon-512\.png/);
});

test("polices hébergées : aucun appel à Google Fonts dans les feuilles de style", async () => {
  for (const css of ["oracle-extras.css", "viceinte-design.css"]) {
    assert.doesNotMatch(await readFile(new URL(`assets/${css}`, root), "utf8"), /fonts\.googleapis\.com/);
  }
  for (const font of ["space-grotesk-latin-wght-normal", "manrope-latin-wght-normal", "space-mono-latin-400-normal", "space-mono-latin-700-normal"]) {
    const file = await readFile(new URL(`assets/fonts/${font}.woff2`, root));
    assert.ok(file.length > 5000, `${font}.woff2 manquant ou vide`);
  }
});

test("accueil : feuille de style et script propres à l'accueil, illustration SMC et blocs de fonctions présents", async () => {
  const html = await readFile(new URL("index.html", root), "utf8");
  assert.match(html, /\/assets\/viceinte-home\.css/);
  assert.match(html, /\/assets\/viceinte-home\.js/);
  assert.match(html, /\/assets\/home-pro\.css/);
  assert.match(html, /\/assets\/home-pro\.js/);
  assert.match(html, /data-vx-chart/);
  assert.match(html, /id="fonctions"/);
  assert.match(html, /href="#pricing"/);
  assert.match(html, /id="graphique"/);
  // Les métriques de l'ancien hero disparaissent; les scripts existants doivent gérer leur absence.
  assert.doesNotMatch(html, /data-home-metric=/);
  for (const hook of ["data-vx-chart", "data-home-sparks", "data-home-news", "home-performance-panel", "id=\"signaux\"", "id=\"pricing\"", "data-sticky-cta", "data-testimonials", "data-contact-email"]) {
    assert.ok(html.includes(hook), `repère manquant dans l'accueil : ${hook}`);
  }
  const order = ["id=\"methode\"", "hp-honest", "id=\"fonctions\"", "id=\"pricing\"", "id=\"graphique\"", "home-pulse", "id=\"news\"", "id=\"signaux\"", "id=\"intelligence\"", "data-testimonials", "id=\"faq\"", "data-contact", "data-sticky-cta"];
  const offsets = order.map((needle) => html.indexOf(needle));
  assert.ok(offsets.every((offset, index) => offset >= 0 && (index === 0 || offset > offsets[index - 1])), "ordre de la page d'accueil incorrect");
  const server = await read("server.mjs");
  const registryStart = server.indexOf("const SITE_CONTENT_REGISTRY = [");
  const registryEnd = server.indexOf("\n];", registryStart);
  const registry = server.slice(registryStart, registryEnd);
  for (const match of html.matchAll(/data-cms=\"([^\"]+)\"/g)) assert.ok(registry.includes(`key: \"${match[1]}\"`), `clé CMS absente du registre : ${match[1]}`);
  assert.match(html, /data-cms="pricing\.premium\.price"/);
  assert.match(html, /data-cms="contact\.email" data-cms-href hidden/);
  const performance = await read("assets/home-performance.js");
  assert.match(performance, /document\.querySelector\(.*data-home-metric/);
  assert.match(performance, /audience=homepage/);
  const homePro = await read("assets/home-pro.js");
  assert.match(homePro, /textContent/);
  assert.doesNotMatch(homePro, /innerHTML/);
  assert.match(homePro, /\/api\/testimonials/);
});

test("paiement iKeePay inline : iframe restreinte, messages d'origine vérifiée et page de suivi présente", async () => {
  const html = await read("paiement.html");
  const js = await read("assets/payments.js");
  const inline = await read("assets/ikeepay-inline.mjs");
  const css = await read("assets/viceinte-design.css");
  assert.match(html, /data-payment-tracking/);
  assert.match(html, /data-ikeepay-modal-root/);
  assert.match(html, /type="module"[^>]*assets\/payments\.js/);
  assert.match(js, /describeIkeepayMessage\(event, frame\.contentWindow\)/);
  assert.match(js, /!message\.trusted/);
  assert.match(inline, /url\.hostname\.endsWith\("\.ikeepay\.com"\)/);
  assert.match(inline, /event\.source === frameWindow/);
  assert.match(js, /redactIkeepayCheckoutUrl/);
  assert.match(js, /iframe-load/);
  assert.match(js, /elapsedMs/);
  assert.doesNotMatch(js, /frame\.contentWindow\.document/);
  assert.match(js, /\/api\/payments\/claim/);
  assert.match(js, /setTimeout\(refreshTracking, trackingDelay\(\)\)/);
  assert.match(js, /Date\.now\(\) - trackingStartedAt < 180000 \? 5000 : 15000/);
  assert.match(js, /textContent/);
  assert.match(css, /\.ikeepay-modal[^\n]*width:min\(450px,100%\)/);
  assert.match(css, /\.ikeepay-modal[^\n]*height:min\(85vh/);
});

test("Command Center : catalogue et historique de paiement affichent XOF et snapshot USD sans recalculer les anciennes commandes", async () => {
  const admin = await read("admin/ui/admin.js");
  const business = await read("admin/ui/modules-business.js");
  assert.match(admin, /fetch\("\/api\/currency\/usd-xof"/);
  assert.match(admin, /équivalent indicatif/);
  assert.match(admin, /paymentAmountUsd/);
  assert.match(admin, /montant USD historique non enregistré/);
  assert.match(business, /orderMoney\(o\)/);
});

test("NEXUS : les sept couches CSS existent, sont chargées une fois et restent limitées aux pages prévues", async () => {
  const pages = ["index.html", "indicateur-smc.html", "dashboard.html", "404.html", "analyse.html", "forgot-password.html", "login.html", "signup.html", "reset-password.html", "paiement.html", "legal.html", "admin-contenu.html", "admin-health.html", "admin-licences.html", "premium-admin.html"];
  const linksByPage = new Map();
  for (const file of pages) {
    const html = await read(file);
    const links = [...html.matchAll(/<link[^>]+href="([^"]+\.css)"[^>]*>/g)].map((match) => match[1]);
    linksByPage.set(file, links);
    const nexus = links.filter((href) => href.includes("nexus-"));
    assert.equal(new Set(nexus).size, nexus.length, `${file} contient un lien NEXUS en double`);
    for (const href of nexus) await stat(new URL(href.slice(1), root));
  }
  const positions = (file) => linksByPage.get(file).filter((href) => href.includes("nexus-"));
  assert.deepEqual(positions("index.html"), ["/assets/nexus-home-patch-01.css", "/assets/nexus-features-oracle-patch-02.css", "/assets/nexus-market-intelligence-patch-03.css", "/assets/nexus-polish-patch-07.css"]);
  assert.deepEqual(positions("indicateur-smc.html"), ["/assets/nexus-smc-patch-04.css", "/assets/nexus-polish-patch-07.css"]);
  assert.deepEqual(positions("dashboard.html"), ["/assets/nexus-dashboard-patch-05.css", "/assets/nexus-robot-control-patch-06.css", "/assets/nexus-polish-patch-07.css"]);
  for (const file of pages.filter((name) => !["index.html", "indicateur-smc.html", "dashboard.html"].includes(name))) {
    assert.deepEqual(positions(file), ["/assets/nexus-polish-patch-07.css"], `${file} ne doit charger que les finitions globales`);
  }
});

test("campagnes : design public limité aux deux pages prévues et module admin chargé", async () => {
  const home = await read("index.html");
  const smc = await read("indicateur-smc.html");
  const payment = await read("paiement.html");
  const admin = await read("admin/index.html");
  const module = await read("admin/ui/modules-campaigns.js");
  assert.match(home, /assets\/seasonal-hero\.css/);
  assert.match(home, /assets\/seasonal-hero\.js/);
  assert.match(smc, /assets\/seasonal-hero\.css/);
  assert.match(smc, /assets\/seasonal-hero\.js/);
  assert.doesNotMatch(payment, /assets\/seasonal-hero/);
  assert.match(admin, /ui\/modules-campaigns\.js/);
  assert.match(module, /campaigns\/save/);
  assert.match(module, /campaigns\/toggle/);
  assert.match(module, /campaigns\/delete/);
});
