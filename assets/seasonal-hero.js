import { getUsdXofRate, renderDualCurrencyPrice } from "/assets/currency-display.mjs";

(function () {
"use strict";
var script = document.currentScript || document.querySelector('script[src*="/assets/seasonal-hero.js"]');
var NS = "http://www.w3.org/2000/svg";
var uid = 0;

function el(tag, props, kids) {
  var e = document.createElement(tag);
  for (var k in props) { if (k === "text") e.textContent = props[k]; else e.setAttribute(k, props[k]); }
  (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
  return e;
}
function sv(tag, attrs, kids) {
  var e = document.createElementNS(NS, tag);
  for (var k in attrs) e.setAttribute(k, attrs[k]);
  (kids || []).forEach(function (c) { e.appendChild(c); });
  return e;
}
var seed = 11;
function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
function pad(n) { return (n < 10 ? "0" : "") + n; }
function safeHref(h) { return /^(\/(?!\/)|#|https:\/\/)/.test(String(h || "")) ? h : "/#pricing"; }
function starPoints(n, R, r) {
  var p = [];
  for (var i = 0; i < n * 2; i++) { var a = -Math.PI / 2 + i * Math.PI / n, rad = i % 2 ? r : R; p.push((Math.cos(a) * rad).toFixed(1) + "," + (Math.sin(a) * rad).toFixed(1)); }
  return p.join(" ");
}

/* ---------- Thèmes de fêtes ---------- */
var THEMES = {
  noel: { label: "Noël", art: "tree", snow: true, bg1: "#04120b", bg2: "#0a2418", glow: "47,191,113", accent: "#f6c76a", accent2: "#f4a24a", up: ["#1faa6a", "#2fd18a", "#7af0b8", "#178a54"], bokeh: ["229,83,91", "47,191,113", "246,199,106"] },
  "nouvel-an": { label: "Nouvel An", art: "fireworks", snow: false, bg1: "#060812", bg2: "#101530", glow: "232,195,90", accent: "#f1d58a", accent2: "#8fb7ff", up: ["#e8c35a", "#f6e3a6", "#c9a23c", "#8fb7ff"], bokeh: ["232,195,90", "143,183,255", "255,255,255"] },
  "saint-valentin": { label: "Saint-Valentin", art: "heart", snow: false, bg1: "#14060b", bg2: "#2a0c18", glow: "236,90,130", accent: "#ffb3c7", accent2: "#ffd7e2", up: ["#ec5a82", "#ff8fb0", "#c93d66", "#ff6f9c"], bokeh: ["236,90,130", "255,179,199", "255,255,255"] },
  aid: { label: "Ramadan & Aïd", art: "crescent", snow: false, bg1: "#06140f", bg2: "#0c2a22", glow: "63,209,132", accent: "#e8c35a", accent2: "#e8c35a", up: ["#2fbf91", "#6fe3b8", "#1c8f6c"], bokeh: ["232,195,90", "63,209,132", "255,255,255"] },
  paques: { label: "Pâques", art: "egg", snow: false, bg1: "#0b1210", bg2: "#17261f", glow: "143,224,176", accent: "#ffd98a", accent2: "#b8a6ff", up: ["#8fe0b0", "#ffd98a", "#b8a6ff", "#ff9fb8"], bokeh: ["143,224,176", "255,217,138", "184,166,255"] },
  independance: { label: "Fête de l'indépendance", art: "wave", snow: false, bg1: "#07140c", bg2: "#13230f", glow: "242,194,48", accent: "#f2c230", accent2: "#e0453d", up: ["#1faa5a", "#f2c230", "#e0453d"], bokeh: ["31,170,90", "242,194,48", "224,69,61"] },
  "black-friday": { label: "Black Friday", art: "percent", snow: false, bg1: "#050505", bg2: "#121212", glow: "255,225,77", accent: "#ffe14d", accent2: "#ff5f7e", up: ["#27e0a3", "#ffe14d", "#ff5f7e"], bokeh: ["255,225,77", "39,224,163", "255,95,126"] },
  perso: { label: "Personnalisé", art: "wave", snow: false, bg1: "#0a0907", bg2: "#181510", glow: "216,183,101", accent: "#d8b765", accent2: "#f1dc9f", up: ["#d8b765", "#f1dc9f", "#9c8545"], bokeh: ["216,183,101", "241,220,159", "255,255,255"] },
};

/* ---------- Étoile dorée rayonnante ---------- */
function addStar(svg, th, cx, cy, k) {
  var gid = "shg" + (++uid);
  svg.appendChild(sv("defs", {}, [sv("radialGradient", { id: gid }, [
    sv("stop", { offset: "0", "stop-color": "#fff6d6", "stop-opacity": ".95" }),
    sv("stop", { offset: ".35", "stop-color": th.accent, "stop-opacity": ".4" }),
    sv("stop", { offset: "1", "stop-color": th.accent, "stop-opacity": "0" })])]));
  var s = sv("g", { transform: "translate(" + cx + " " + cy + ") scale(" + k + ")" });
  s.appendChild(sv("circle", { r: 54, fill: "url(#" + gid + ")", "class": "tw" }));
  s.appendChild(sv("path", { d: "M-58 0H58M0 -58V58", stroke: "#fff6d6", "stroke-width": 0.8, opacity: ".55" }));
  s.appendChild(sv("polygon", { points: starPoints(4, 30, 4.5), fill: "#fff3c4", opacity: ".9" }));
  s.appendChild(sv("polygon", { points: starPoints(8, 20, 6), fill: th.accent }));
  svg.appendChild(s);
}

/* ---------- Motif 1 : sapin de chandeliers (Noël) ---------- */
function artTree(th) {
  var cx = 180, topY = 64, baseY = 372, halfW = 128;
  var svg = sv("svg", { viewBox: "0 0 360 400", "class": "sh-art", role: "img", "aria-label": "Un sapin formé de chandeliers de trading, surmonté d'une étoile dorée" });
  svg.appendChild(sv("ellipse", { cx: cx, cy: baseY + 4, rx: 150, ry: 11, fill: "none", stroke: th.accent, "stroke-opacity": ".4" }));
  var g = sv("g", {}), step = window.innerWidth < 600 ? 8 : 6.4, cw = step < 7 ? 4 : 5;
  for (var x = cx - halfW; x <= cx + halfW; x += step) {
    var t = Math.abs(x - cx) / halfW, tt = t * 6, tier = Math.floor(tt), shaped = (tier + (tt - tier) * 0.5) / 6;
    var top = topY + 20 + shaped * (baseY - topY - 20) + (rnd() - 0.5) * 5;
    for (var y = top; y < baseY - 6; y += 9 + rnd() * 5) {
      var bh = 5 + rnd() * 9, wick = 3 + rnd() * 4, roll = rnd();
      var col = roll > 0.93 ? th.accent2 : th.up[Math.floor(rnd() * th.up.length)];
      var bx = x + (rnd() - 0.5) * 1.4;
      g.appendChild(sv("line", { x1: bx + cw / 2, x2: bx + cw / 2, y1: y - wick, y2: y + bh + wick, stroke: col, "stroke-width": 1, opacity: ".8" }));
      var r = sv("rect", { x: bx, y: y, width: cw, height: bh, rx: 0.8, fill: col, opacity: (0.55 + 0.45 * rnd()).toFixed(2) });
      if (roll > 0.93 || roll < 0.025) { r.setAttribute("class", "tw"); r.style.animationDelay = (rnd() * 3).toFixed(2) + "s"; }
      g.appendChild(r);
    }
  }
  svg.appendChild(g);
  [[0.34, 1], [0.52, -1], [0.70, 1], [0.88, -1]].forEach(function (s, idx) {
    var y = topY + 20 + s[0] * (baseY - topY - 20), hw = halfW * s[0] * 0.98;
    var x1 = cx - hw, y1 = y + 14 * s[1], x2 = cx + hw, y2 = y - 14 * s[1], qx = cx, qy = y + 26;
    svg.appendChild(sv("path", { d: "M" + x1.toFixed(1) + " " + y1.toFixed(1) + " Q" + qx + " " + qy.toFixed(1) + " " + x2.toFixed(1) + " " + y2.toFixed(1), fill: "none", stroke: th.accent, "stroke-width": 1.5, "stroke-linecap": "round", opacity: ".85" }));
    for (var i = 0; i <= 14; i++) {
      var u = i / 14, a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u;
      var lamp = sv("circle", { cx: (a * x1 + b * qx + c * x2).toFixed(1), cy: (a * y1 + b * qy + c * y2).toFixed(1), r: 1.9, fill: i % 3 ? "#fff1c1" : th.accent, "class": "tw" });
      lamp.style.animationDelay = ((i * 0.23 + idx * 0.4) % 3).toFixed(2) + "s";
      svg.appendChild(lamp);
    }
  });
  addStar(svg, th, cx, topY, 1);
  return svg;
}

/* ---------- Motif 2 : forme remplie de chandeliers (cœur, croissant, œuf, %) ---------- */
function artShape(th, label, mask, colorOf, deco) {
  var svg = sv("svg", { viewBox: "0 0 360 400", "class": "sh-art", role: "img", "aria-label": label });
  svg.appendChild(sv("circle", { cx: 180, cy: 200, r: 150, fill: "rgba(" + th.glow + ",.10)" }));
  var g = sv("g", {}), step = window.innerWidth < 600 ? 8 : 6.4, cw = step < 7 ? 4 : 5;
  for (var x = 46; x <= 314; x += step) {
    for (var y = 56; y <= 346; y += 9 + rnd() * 4) {
      var u = (x - 180) / 130, v = (y - 200) / 140;
      if (!mask(u, v)) continue;
      var bh = 5 + rnd() * 9, wick = 3 + rnd() * 4, roll = rnd();
      var col = colorOf ? colorOf(u, v, roll) : (roll > 0.93 ? th.accent2 : th.up[Math.floor(rnd() * th.up.length)]);
      var bx = x + (rnd() - 0.5) * 1.4;
      g.appendChild(sv("line", { x1: bx + cw / 2, x2: bx + cw / 2, y1: y - wick, y2: y + bh + wick, stroke: col, "stroke-width": 1, opacity: ".8" }));
      var r = sv("rect", { x: bx, y: y, width: cw, height: bh, rx: 0.8, fill: col, opacity: (0.6 + 0.4 * rnd()).toFixed(2) });
      if (roll > 0.94 || roll < 0.025) { r.setAttribute("class", "tw"); r.style.animationDelay = (rnd() * 3).toFixed(2) + "s"; }
      g.appendChild(r);
    }
  }
  svg.appendChild(g);
  if (deco) deco(svg, th);
  return svg;
}
function artHeart(th) {
  return artShape(th, "Un cœur formé de chandeliers de trading", function (u, v) {
    var x = u * 1.25, y = -v * 1.25 + 0.15, a = x * x + y * y - 1;
    return a * a * a - x * x * y * y * y <= 0;
  });
}
function artCrescent(th) {
  return artShape(th, "Un croissant de lune formé de chandeliers, avec une étoile dorée", function (u, v) {
    return u * u + v * v <= 0.85 && (u - 0.42) * (u - 0.42) + (v + 0.12) * (v + 0.12) > 0.61;
  }, null, function (svg, t) { addStar(svg, t, 268, 150, 0.6); });
}
function artEgg(th) {
  return artShape(th, "Un œuf de Pâques rayé formé de chandeliers", function (u, v) {
    var w = Math.sqrt(Math.max(0, 1 - v * v)) * (0.78 + 0.12 * v);
    return v > -1 && v < 1 && Math.abs(u) <= w;
  }, function (u, v, roll) { return th.up[Math.floor((v + 1) * 2.5) % th.up.length]; });
}
function artPercent(th) {
  return artShape(th, "Un grand signe pourcentage formé de chandeliers", function (u, v) {
    var c1 = (u + 0.45) * (u + 0.45) + (v + 0.45) * (v + 0.45) <= 0.075;
    var c2 = (u - 0.45) * (u - 0.45) + (v - 0.45) * (v - 0.45) <= 0.075;
    var slash = Math.abs(u + v) < 0.17 && Math.abs(u) < 0.78;
    return c1 || c2 || slash;
  });
}

/* ---------- Motif 3 : feux d'artifice de chandeliers (Nouvel An) ---------- */
function artFireworks(th) {
  var svg = sv("svg", { viewBox: "0 0 360 400", "class": "sh-art", role: "img", "aria-label": "Des feux d'artifice formés de chandeliers de trading" });
  [[110, 150, 1], [255, 120, 0.85], [195, 262, 1.1]].forEach(function (b, bi) {
    var rays = 16, off = rnd() * 0.4;
    svg.appendChild(sv("circle", { cx: b[0], cy: b[1], r: 70 * b[2], fill: "rgba(" + th.glow + ",.08)" }));
    for (var j = 0; j < rays; j++) {
      var ang = off + j * Math.PI * 2 / rays, col = th.up[(j + bi) % th.up.length];
      for (var k = 1; k <= 5; k++) {
        var d = (12 + k * 11) * b[2], x = b[0] + Math.cos(ang) * d, y = b[1] + Math.sin(ang) * d;
        var bh = (9 - k) * 1.1 * b[2] + 2;
        svg.appendChild(sv("line", { x1: x + 2, x2: x + 2, y1: y - bh * 0.8, y2: y + bh * 1.8, stroke: col, "stroke-width": 1, opacity: (0.85 - k * 0.12).toFixed(2) }));
        var r = sv("rect", { x: x, y: y, width: 4, height: bh, rx: 0.8, fill: j % 5 === 0 ? th.accent2 : col, opacity: (0.95 - k * 0.14).toFixed(2) });
        if ((j + k) % 6 === 0) { r.setAttribute("class", "tw"); r.style.animationDelay = (rnd() * 3).toFixed(2) + "s"; }
        svg.appendChild(r);
      }
    }
    svg.appendChild(sv("circle", { cx: b[0], cy: b[1], r: 4, fill: th.accent, opacity: ".9", "class": "tw" }));
  });
  return svg;
}

/* ---------- Motif 4 : chandeliers en tendance haussière ---------- */
function artWave(th) {
  var svg = sv("svg", { viewBox: "0 0 360 400", "class": "sh-art", role: "img", "aria-label": "Des chandeliers de trading en tendance haussière" });
  var n = window.innerWidth < 600 ? 28 : 42, w = 330 / n, price = 330, pts = [];
  svg.appendChild(sv("circle", { cx: 270, cy: 92, r: 54, fill: "rgba(" + th.glow + ",.16)" }));
  svg.appendChild(sv("circle", { cx: 270, cy: 92, r: 30, fill: th.accent, opacity: ".9" }));
  for (var i = 0; i < n; i++) {
    var open = price, close = Math.max(70, Math.min(340, open - 3.4 + (rnd() - 0.5) * 30));
    price = close;
    var x = 15 + i * w, hi = Math.min(open, close) - rnd() * 10, lo = Math.max(open, close) + rnd() * 10, up = close < open;
    var col = up ? th.up[i % th.up.length] : th.accent2;
    svg.appendChild(sv("line", { x1: x + w * 0.31, x2: x + w * 0.31, y1: hi, y2: lo, stroke: col, "stroke-width": 1, opacity: ".8" }));
    var body = sv("rect", { x: x, y: Math.min(open, close), width: w * 0.62, height: Math.max(2, Math.abs(open - close)), rx: 1, fill: col, opacity: ".9" });
    if (i % 9 === 4) { body.setAttribute("class", "tw"); body.style.animationDelay = (rnd() * 3).toFixed(2) + "s"; }
    svg.appendChild(body);
    pts.push((x + w * 0.31).toFixed(1) + "," + close.toFixed(1));
  }
  svg.appendChild(sv("polyline", { points: pts.join(" "), fill: "none", stroke: th.accent, "stroke-width": 5, opacity: ".18", "stroke-linejoin": "round" }));
  svg.appendChild(sv("polyline", { points: pts.join(" "), fill: "none", stroke: th.accent, "stroke-width": 1.6, "stroke-linejoin": "round" }));
  return svg;
}

var ARTS = { tree: artTree, heart: artHeart, crescent: artCrescent, egg: artEgg, percent: artPercent, fireworks: artFireworks, wave: artWave };

/* ---------- Guirlande lumineuse du haut ---------- */
function lightString(th) {
  var svg = sv("svg", { viewBox: "0 0 1200 60", "class": "sh-lights", preserveAspectRatio: "xMidYMin slice", "aria-hidden": "true" });
  var segs = 6, w = 1200 / segs;
  for (var s = 0; s < segs; s++) {
    var x1 = s * w, x2 = x1 + w, mx = x1 + w / 2, qy = 46;
    svg.appendChild(sv("path", { d: "M" + x1 + " 2 Q" + mx + " " + qy + " " + x2 + " 2", fill: "none", stroke: "rgba(255,255,255,.18)", "stroke-width": 1 }));
    for (var i = 1; i < 8; i++) {
      var u = i / 8, a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u;
      var dot = sv("circle", { cx: (a * x1 + b * mx + c * x2).toFixed(1), cy: (a * 2 + b * qy + c * 2).toFixed(1), r: 3, fill: "rgb(" + th.bokeh[(s + i) % th.bokeh.length] + ")", "class": "tw" });
      dot.style.animationDelay = (((s * 7 + i) * 0.37) % 3).toFixed(2) + "s";
      svg.appendChild(dot);
    }
  }
  return svg;
}

/* ---------- Halos flous et neige (canvas) ---------- */
function fx(canvas, th) {
  var ctx = canvas.getContext("2d");
  if (!ctx) return function () {};
  var w = 0, h = 0, parts = [], raf = 0, alive = true, timer = 0;
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var dpr = Math.min(window.devicePixelRatio || 1, 2);
  function size() {
    var r = canvas.getBoundingClientRect(); w = r.width; h = r.height;
    canvas.width = Math.max(1, w * dpr); canvas.height = Math.max(1, h * dpr); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function init() {
    parts = []; var i, nb = w < 600 ? 16 : 28, ns = th.snow ? (w < 600 ? 45 : 95) : 0;
    for (i = 0; i < nb; i++) parts.push({ k: 0, x: Math.random() * w, y: Math.random() * h, r: 12 + Math.random() * 38, vx: (Math.random() - 0.5) * 0.12, vy: (Math.random() - 0.5) * 0.08, c: th.bokeh[i % th.bokeh.length], a: 0.05 + Math.random() * 0.1 });
    for (i = 0; i < ns; i++) parts.push({ k: 1, x: Math.random() * w, y: Math.random() * h, r: 0.6 + Math.random() * 1.8, vy: 0.25 + Math.random() * 0.7, ph: Math.random() * 6.28, a: 0.35 + Math.random() * 0.5 });
  }
  function frame(t) {
    if (!alive) return;
    ctx.clearRect(0, 0, w, h);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.k === 0) {
        p.x += p.vx; p.y += p.vy;
        if (p.x < -50) p.x = w + 50; if (p.x > w + 50) p.x = -50; if (p.y < -50) p.y = h + 50; if (p.y > h + 50) p.y = -50;
        var g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        g.addColorStop(0, "rgba(" + p.c + "," + (p.a * 1.6) + ")"); g.addColorStop(1, "rgba(" + p.c + ",0)");
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
      } else {
        p.y += p.vy; p.x += Math.sin(t / 1500 + p.ph) * 0.25;
        if (p.y > h + 4) { p.y = -4; p.x = Math.random() * w; }
        ctx.fillStyle = "rgba(255,255,255," + p.a + ")"; ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
      }
    }
    if (!reduced) raf = requestAnimationFrame(frame);
  }
  function vis() { cancelAnimationFrame(raf); if (!document.hidden && !reduced && alive) raf = requestAnimationFrame(frame); }
  function onResize() { clearTimeout(timer); timer = setTimeout(function () { size(); init(); if (reduced) frame(0); }, 150); }
  size(); init(); frame(0); if (!reduced) raf = requestAnimationFrame(frame);
  document.addEventListener("visibilitychange", vis); window.addEventListener("resize", onResize);
  return function () { alive = false; cancelAnimationFrame(raf); clearTimeout(timer); document.removeEventListener("visibilitychange", vis); window.removeEventListener("resize", onResize); };
}

/* ---------- Les deux produits ---------- */
var PRODUCTS = [
  { id: "premium_monthly", title: "Abonnement Oracle Premium", text: "Analyses, signaux et tableau de bord complets sur votre espace membre.", href: "/#pricing", cta: "Voir l'abonnement" },
  { id: "smc_license", title: "Licence Advanced SMC Suite", text: "L'indicateur MetaTrader 5, acheté à part : compatible avec l'abonnement.", href: "/indicateur-smc.html#licence", cta: "Voir la licence" },
];
function cardsBlock(prices) {
  return el("div", { "class": "sh-cards" }, PRODUCTS.map(function (p) {
    var price = el("span", { "class": "sh-price" }); prices[p.id] = price;
    return el("article", { "class": "sh-card" }, [el("h3", { text: p.title }), el("p", { text: p.text }), price, el("a", { "class": "sh-cta sm", href: p.href, text: p.cta })]);
  }));
}
function loadPrices(prices) {
  Promise.all([
    fetch("/api/catalog", { credentials: "omit", cache: "no-store" }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
    getUsdXofRate(),
  ]).then(function (results) {
    var d = results[0], rate = results[1];
    if (!d || !Array.isArray(d.products)) return;
    d.products.forEach(function (p) {
      var t = prices[p.id];
      if (!t || !(p.amount >= 0)) return;
      var now = p.discountedAmount > 0 && p.discountedAmount < p.amount ? p.discountedAmount : p.amount;
      t.textContent = "";
      if (String(p.currency).toUpperCase() === "XOF") {
        if (now !== p.amount) {
          var oldPrice = el("s", { "class": "sh-price-before" });
          renderDualCurrencyPrice(oldPrice, p.amount, rate);
          t.appendChild(oldPrice);
        }
        var activePrice = el("span", { "class": "sh-price-current" });
        renderDualCurrencyPrice(activePrice, now, rate);
        t.appendChild(activePrice);
      } else {
        if (now !== p.amount) t.appendChild(el("s", { text: p.amount + " " + p.currency }));
        t.appendChild(document.createTextNode(now + " " + p.currency));
      }
    });
  }).catch(function () {});
}

/* ---------- Rendu d'une campagne ---------- */
function render(host, c, opts) {
  opts = opts || {};
  var th = THEMES[c.theme] || THEMES.noel, ends = new Date(c.endsAt);
  host.className = "sh" + (opts.compact ? " sh-compact" : "");
  host.textContent = "";
  host.style.setProperty("--sh-bg1", th.bg1); host.style.setProperty("--sh-bg2", th.bg2);
  host.style.setProperty("--sh-glow", th.glow); host.style.setProperty("--sh-accent", th.accent);
  seed = 11;
  var canvas = el("canvas", { "class": "sh-fx", "aria-hidden": "true" });
  var nums = {}, count = el("div", { "class": "sh-count", role: "timer", "aria-label": "Temps restant avant la fin de l'offre" });
  [["d", "j"], ["h", ":"], ["m", ":"], ["s", ""]].forEach(function (u) { var b = el("span", { text: "00" }); nums[u[0]] = b; count.appendChild(b); if (u[1]) count.appendChild(el("i", { text: u[1] })); });
  var copy = el("div", { "class": "sh-copy" }, [
    el("span", { "class": "sh-pill", text: c.pill || th.label }),
    el("h2", { "class": "sh-title", text: c.title || "Offre spéciale" }),
    el("p", { "class": "sh-hl" }, [c.highlight ? el("b", { text: c.highlight + " " }) : null, document.createTextNode(c.text || "")]),
    c.badge ? el("span", { "class": "sh-badge", text: c.badge }) : null,
    el("p", { "class": "sh-ends", text: "Se termine dans" }), count,
    el("small", { "class": "sh-date", text: "Jusqu'au " + ends.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }) + " à " + ends.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) }),
    el("a", { "class": "sh-cta", href: safeHref(c.ctaHref), text: (c.ctaLabel || "Voir les offres") + " →" }),
  ]);
  var art = (ARTS[th.art] || artWave)(th);
  host.appendChild(canvas); host.appendChild(lightString(th));
  host.appendChild(el("div", { "class": "sh-inner" }, [copy, el("div", { "class": "sh-artwrap" }, [art])]));
  if (c.showCards !== false) { var prices = {}; host.appendChild(cardsBlock(prices)); loadPrices(prices); }
  host.appendChild(el("p", { "class": "sh-note", text: c.note || "Le trading comporte des risques de perte. Les prix et réductions affichés sont ceux appliqués à la commande." }));
  var timer, stopFx = fx(canvas, th);
  function tick() {
    var s = Math.floor((ends.getTime() - Date.now()) / 1000);
    if (!host.isConnected) { clearInterval(timer); stopFx(); return; }
    if (s <= 0) { clearInterval(timer); stopFx(); if (!opts.compact && host.parentNode) host.parentNode.removeChild(host); return; }
    nums.d.textContent = pad(Math.floor(s / 86400)); nums.h.textContent = pad(Math.floor((s % 86400) / 3600));
    nums.m.textContent = pad(Math.floor((s % 3600) / 60)); nums.s.textContent = pad(s % 60);
  }
  tick(); timer = setInterval(tick, 1000);
  return { destroy: function () { clearInterval(timer); stopFx(); } };
}

window.ViceinteSeasonal = { render: render, themes: Object.keys(THEMES).reduce(function (o, k) { o[k] = THEMES[k].label; return o; }, {}) };

/* ---------- Montage automatique sur les pages publiques ---------- */
function fromData(d) {
  if (!d.theme || !d.ends) return null;
  return { theme: d.theme, endsAt: d.ends, pill: d.pill, title: d.title, highlight: d.highlight, text: d.text, ctaLabel: d.cta, ctaHref: d.href, badge: d.badge };
}
function autoMount() {
  var anchor = document.querySelector("#pricing, #licence");
  if (!anchor || document.getElementById("seasonal-hero")) return;
  var data = (script && script.dataset) || {};
  fetch("/api/campaigns/active", { credentials: "omit" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) { return j && j.campaign ? j.campaign : null; })
    .catch(function () { return null; })
    .then(function (c) {
      c = c || fromData(data);
      if (!c || isNaN(new Date(c.endsAt).getTime()) || new Date(c.endsAt).getTime() <= Date.now()) return;
      var host = el("section", { id: "seasonal-hero", "aria-label": "Offre de saison" });
      anchor.parentNode.insertBefore(host, anchor);
      render(host, c);
    });
}
autoMount();
})();
