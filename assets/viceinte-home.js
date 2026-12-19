/* Viceinté — accueil : illustration pédagogique d'un setup SMC + halo des cartes.
   Tout est dessiné en SVG (aucune image, aucun appel réseau). */
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- Halo qui suit le curseur sur les cartes ---------- */
  document.addEventListener("pointermove", (event) => {
    const tile = event.target.closest && event.target.closest(".vx-tile");
    if (!tile) return;
    const box = tile.getBoundingClientRect();
    tile.style.setProperty("--mx", `${event.clientX - box.left}px`);
    tile.style.setProperty("--my", `${event.clientY - box.top}px`);
  }, { passive: true });

  /* ---------- Illustration du héros ---------- */
  const svg = document.querySelector("[data-vx-chart] .vx-chart-svg");
  if (!svg) return;

  const X0 = 22;
  const STEP = 14.2;
  const x = (i) => X0 + i * STEP;
  const y = (p) => 26 + (80.5 - p) * 9.9;

  // Clôtures d'un scénario volontairement lisible : jambe baissière, prise de liquidité,
  // dernière bougie baissière (order block), impulsion haussière (FVG + cassure de
  // structure), retour dans la zone, puis réaction.
  const closes = [65, 63.5, 64.5, 61.5, 60, 61, 58, 56.5, 57.5, 54, 52.5, 54, 51.5, 52.5, 50, 51, 47.5, 49,
    46, 58, 62.5, 65, 63, 60.5, 58, 55, 52, 49.5, 53, 57, 60, 59, 63, 66, 65, 69, 72, 71, 75, 78];
  const forced = {
    16: { l: 44 },
    18: { o: 49, h: 49.6, l: 45.2 },
    19: { o: 46.5, h: 58.6, l: 46.2 },
    20: { o: 58, h: 63, l: 57.2 },
    21: { o: 62.5, h: 66, l: 61 },
    27: { l: 47.8 },
  };
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

  const candles = closes.map((c, i) => {
    const o = i === 0 ? 66 : closes[i - 1];
    const f = forced[i] || {};
    const open = f.o ?? o;
    return {
      o: open,
      c,
      h: f.h ?? Math.max(open, c) + 0.4 + rnd() * 1.2,
      l: f.l ?? Math.min(open, c) - 0.4 - rnd() * 1.2,
    };
  });

  const el = (name, attrs = {}, parent = svg) => {
    const node = document.createElementNS(NS, name);
    Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
    parent.appendChild(node);
    return node;
  };

  // Grille discrète.
  [60, 150, 240, 330, 400].forEach((gy) => el("line", { class: "vx-grid", x1: 10, x2: 630, y1: gy, y2: gy }));

  // Zones d'abord (derrière les bougies).
  const ob = el("rect", {
    class: "vx-zone vx-ob", x: x(18) - 6, y: y(49.6), width: x(34) - x(18) + 6, height: y(45.2) - y(49.6), rx: 3,
  });
  const fvg = el("rect", {
    class: "vx-zone vx-fvg", x: x(19) - 5, y: y(61), width: x(26) - x(19) + 5, height: y(58.6) - y(61), rx: 2,
  });
  const bos = el("line", { class: "vx-zone vx-bos", x1: x(11), x2: x(21), y1: y(55.5), y2: y(55.5) });

  const nodes = candles.map((k, i) => {
    const up = k.c >= k.o;
    const group = el("g", { class: `vx-candle ${up ? "up" : "down"}` });
    el("line", { class: "vx-wick", x1: x(i), x2: x(i), y1: y(k.h), y2: y(k.l) }, group);
    const top = y(Math.max(k.o, k.c));
    el("rect", { x: x(i) - 4.5, y: top, width: 9, height: Math.max(2, y(Math.min(k.o, k.c)) - top), rx: 1 }, group);
    return group;
  });

  // Étiquettes.
  const tag = (kind, text, tx, ty, anchor = "start") => {
    const width = text.length * 6.4 + 18;
    const left = anchor === "end" ? tx - width : anchor === "middle" ? tx - width / 2 : tx;
    const group = el("g", { class: `vx-zone vx-tag vx-tag-${kind}` });
    el("rect", { x: left, y: ty, width, height: 22, rx: 11 }, group);
    const label = el("text", { x: left + width / 2, y: ty + 15, "text-anchor": "middle" }, group);
    label.textContent = text;
    return group;
  };
  const tagOb = tag("gold", "Order block", x(34) + 8, y(47.4) - 11);
  const tagFvg = tag("blue", "FVG", x(19) - 12, y(59.8) - 11, "end");
  const tagBos = tag("white", "Cassure de structure", x(11) - 8, y(55.5) - 28, "end");
  const tagSweep = tag("white", "Liquidité prise", x(16), y(44) + 8, "middle");
  const tagHit = tag("gold", "Réaction sur la zone", x(27), y(47.8) + 24, "middle");

  const hit = el("circle", { class: "vx-hit", cx: x(27), cy: y(47.8), r: 5 });
  const pulse = el("circle", { class: "vx-pulse", cx: x(27), cy: y(47.8), r: 8 });

  const reveal = (node) => node.classList.add("on");
  const events = {
    16: [tagSweep],
    20: [bos, tagBos],
    21: [ob, fvg, tagOb, tagFvg],
    28: [hit, pulse, tagHit],
  };

  const show = (i) => {
    reveal(nodes[i]);
    (events[i] || []).forEach(reveal);
  };

  if (reduce) {
    nodes.forEach((_, i) => show(i));
    return;
  }

  let index = 0;
  let timer = null;
  const tick = () => {
    if (document.visibilityState === "hidden") {
      timer = setTimeout(tick, 400);
      return;
    }
    show(index);
    index += 1;
    if (index < nodes.length) timer = setTimeout(tick, index > 18 && index < 29 ? 95 : 55);
  };
  timer = setTimeout(tick, 450);
})();
