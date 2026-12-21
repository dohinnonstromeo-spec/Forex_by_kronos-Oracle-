/* Viceinté NEXUS : animations de l'accueil.
   Panneau d'analyse du hero (synchronisé sur l'illustration), onglets SMC, processus d'analyse.
   Aucune donnée réelle, aucun appel réseau. */
(() => {
  "use strict";
  const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- 1. Panneau d'analyse du hero ---------- */
  const panel = document.querySelector("[data-nx-oracle]");
  const svg = document.querySelector("[data-vx-chart] .vx-chart-svg");
  if (panel && svg) {
    const steps = {};
    panel.querySelectorAll("[data-nx-step]").forEach((node) => { steps[node.dataset.nxStep] = node; });
    const plan = panel.querySelector("[data-nx-plan]");
    const on = (key) => { if (steps[key]) steps[key].classList.add("is-on"); };
    const showAll = () => { Object.keys(steps).forEach(on); plan && plan.classList.add("is-on"); };

    if (reduce) {
      showAll();
    } else {
      setTimeout(() => on("read"), 700);
      const watch = (selector, run) => {
        const target = svg.querySelector(selector);
        if (!target) return;
        const check = () => {
          if (!target.classList.contains("on")) return false;
          run();
          return true;
        };
        if (check()) return;
        const observer = new MutationObserver(() => { if (check()) observer.disconnect(); });
        observer.observe(target, { attributes: true, attributeFilter: ["class"] });
      };
      // Les éléments sont créés par viceinte-home.js : on attend un instant s'ils n'existent pas encore.
      const start = () => {
        watch(".vx-bos", () => on("bos"));
        watch(".vx-ob", () => on("zone"));
        watch(".vx-hit", () => {
          on("price");
          setTimeout(() => on("plan"), 450);
          setTimeout(() => plan && plan.classList.add("is-on"), 900);
        });
      };
      if (svg.querySelector(".vx-ob")) start(); else setTimeout(start, 600);
    }
  }

  /* ---------- 2. Onglets de la démonstration SMC ---------- */
  const tabs = Array.from(document.querySelectorAll("[data-nx-tab]"));
  const shot = document.querySelector("[data-nx-shot]");
  const caption = document.querySelector("[data-nx-caption]");
  const panelEl = document.getElementById("nx-panel");
  if (tabs.length && shot && caption) {
    const slides = [
      { src: "/assets/smc/feature-structure.jpg", alt: "Structure BOS et CHoCH détectée", text: "Les cassures de structure (BOS) et les changements de caractère (CHoCH) sont repérés et étiquetés pour toi." },
      { src: "/assets/smc/feature-zones.jpg", alt: "Zones order block, FVG et BPR tracées par l'indicateur", text: "Order blocks, fair value gaps et zones BPR sont tracés directement sur ton graphique." },
      { src: "/assets/smc/feature-fvg.jpg", alt: "Fibonacci 50 % et zone OTE", text: "Le niveau de Fibonacci 50 % et la zone d'entrée optimale (OTE) te donnent un point de repère précis." },
      { src: "/assets/smc/feature-trends.jpg", alt: "Tableau multi-unités de temps et sessions", text: "Un tableau multi-unités de temps et les sessions de trading pour garder la vue d'ensemble." },
      { src: "/assets/smc/feature-calculator.jpg", alt: "Plan de trade avec stop et objectifs", text: "Un plan de trade avec stop, objectifs et calcul du risque, pour décider avec méthode." },
    ];
    let current = 0;
    const select = (index, focus) => {
      current = (index + slides.length) % slides.length;
      tabs.forEach((tab, i) => {
        const active = i === current;
        tab.setAttribute("aria-selected", String(active));
        tab.tabIndex = active ? 0 : -1;
        if (active && focus) tab.focus();
      });
      const slide = slides[current];
      if (panelEl) panelEl.setAttribute("aria-labelledby", `nx-tab-${current}`);
      const apply = () => {
        shot.src = slide.src;
        shot.alt = slide.alt;
        caption.textContent = slide.text;
        shot.classList.remove("is-swap");
      };
      if (reduce) { apply(); return; }
      shot.classList.add("is-swap");
      setTimeout(apply, 180);
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => select(i, false));
      tab.addEventListener("keydown", (event) => {
        const keys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
        if (event.key in keys) { event.preventDefault(); select(current + keys[event.key], true); }
        else if (event.key === "Home") { event.preventDefault(); select(0, true); }
        else if (event.key === "End") { event.preventDefault(); select(slides.length - 1, true); }
      });
    });
  }
})();
