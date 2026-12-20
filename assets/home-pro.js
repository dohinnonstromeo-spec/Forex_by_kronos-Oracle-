(function () {
"use strict";
document.documentElement.classList.add("hp-js");
function $(s, r) { return (r || document).querySelector(s); }
function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
function el(tag, props, kids) {
  var e = document.createElement(tag);
  for (var k in props) { if (k === "text") e.textContent = props[k]; else e.setAttribute(k, props[k]); }
  (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
  return e;
}
function json(url, withCookies) {
  return fetch(url, { credentials: withCookies ? "same-origin" : "omit" })
    .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
}

/* 1. Apparition douce */
var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
var items = $$(".hp-reveal");
if (!("IntersectionObserver" in window) || reduced) {
  items.forEach(function (n) { n.classList.add("is-in"); });
} else {
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); } });
  }, { threshold: 0.12 });
  items.forEach(function (n) { io.observe(n); });
}

/* 2. Contact : valeurs saisies dans l'admin (WhatsApp, email, nom) */
json("/api/site-content").then(function (d) {
  var o = (d && d.overrides) || {}, section = $("[data-contact]");
  if (!section) return;
  var wa = String(o["contact.whatsapp"] || "").replace(/[^\d]/g, "");
  var mail = String(o["contact.email"] || "").trim();
  var name = String(o["contact.name"] || "").trim(), role = String(o["contact.role"] || "").trim();
  var ok = false;
  var a = $("[data-contact-whatsapp]", section);
  if (a && /^\d{8,15}$/.test(wa)) { a.href = "https://wa.me/" + wa; a.hidden = false; ok = true; }
  var m = $("[data-contact-email]", section);
  if (m && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) { m.href = "mailto:" + mail; m.hidden = false; ok = true; }
  var n = $("[data-contact-name]", section);
  if (n && name) { n.textContent = role ? name + " · " + role : name; n.hidden = false; }
  section.hidden = !ok;
});

/* 3. Avis clients : uniquement ceux publiés avec accord */
json("/api/testimonials").then(function (d) {
  var list = d && Array.isArray(d.testimonials) ? d.testimonials.slice(0, 6) : [];
  var box = $("[data-testimonials]"), grid = box && $("[data-testimonials-list]", box);
  if (!box || !grid || !list.length) return;
  grid.textContent = "";
  list.forEach(function (t) {
    var who = [t.name, t.detail].filter(Boolean).join(" · ");
    grid.appendChild(el("figure", { "class": "hp-quote" }, [el("blockquote", { text: String(t.text || "").slice(0, 300) }), el("figcaption", { text: who })]));
  });
  box.hidden = false;
});

/* 4. Bouton collant mobile (absent pour les membres connectés) */
var bar = $("[data-sticky-cta]");
if (bar) {
  json("/api/me", true).then(function (me) {
    if (me && me.ok) return;
    function show() { bar.hidden = !(window.innerWidth <= 720 && window.scrollY > 640); }
    window.addEventListener("scroll", show, { passive: true });
    window.addEventListener("resize", show);
    show();
  });
}

/* 5. Transparence : le panneau de chiffres n'apparaît que s'il contient de vraies données */
var live = $("[data-proof-live]"), wait = $("[data-proof-wait]");
if (live && wait) {
  var tries = 0, timer = setInterval(function () {
    tries += 1;
    var hasData = $(".home-performance-stats", live) && $(".home-performance-stats", live).children.length > 0 && !$(".oracle-skeleton", live);
    if (hasData) { live.hidden = false; wait.hidden = true; clearInterval(timer); }
    else if (tries > 20) clearInterval(timer);
  }, 500);
}
})();
