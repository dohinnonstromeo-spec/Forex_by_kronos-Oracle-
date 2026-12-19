// Tests du menu et du pied de page partagés (scripts/sync-chrome.mjs).
// Lancer : node --test scripts/chrome-tests.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PAGES, render, replaceRegion, syncAll } from "./sync-chrome.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFile(new URL(file, root), "utf8");
const sitePages = Object.entries(PAGES).filter(([, config]) => config.nav === "site" || config.links);
const adminPages = Object.entries(PAGES).filter(([, config]) => config.nav === "admin");

test("toutes les pages sont à jour avec les modèles", async () => {
  assert.deepEqual(await syncAll({ write: false }), []);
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
    assert.ok((await read(file)).includes('src="/assets/auth.js"'), `${file} ne charge pas auth.js`);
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
