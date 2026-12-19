/* Viceinté — comportements d'interface (étape 1 : menu mobile).
   Le menu reste utilisable sans ce script ; il ne fait qu'ajouter le bouton burger. */
(() => {
  const header = document.querySelector(".home-header, .oracle-nav");
  const inner = header && header.querySelector(".oracle-nav-inner, .home-nav");
  const links = inner && inner.querySelector(".oracle-links, .home-links");
  if (!header || !inner || !links) return;

  if (!links.id) links.id = "vx-menu";
  const burger = document.createElement("button");
  burger.type = "button";
  burger.className = "vx-burger";
  burger.setAttribute("aria-label", "Ouvrir le menu");
  burger.setAttribute("aria-expanded", "false");
  burger.setAttribute("aria-controls", links.id);
  burger.append(document.createElement("span"));
  inner.insertBefore(burger, links.nextSibling);
  document.body.classList.add("vx-nav-ready");

  const setOpen = (open) => {
    header.classList.toggle("vx-open", open);
    burger.setAttribute("aria-expanded", String(open));
    burger.setAttribute("aria-label", open ? "Fermer le menu" : "Ouvrir le menu");
  };
  burger.addEventListener("click", () => setOpen(!header.classList.contains("vx-open")));
  links.addEventListener("click", (event) => {
    if (event.target.closest("a")) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && header.classList.contains("vx-open")) {
      setOpen(false);
      burger.focus();
    }
  });
  document.addEventListener("click", (event) => {
    if (header.classList.contains("vx-open") && !header.contains(event.target)) setOpen(false);
  });
  window.matchMedia("(min-width: 901px)").addEventListener("change", (event) => {
    if (event.matches) setOpen(false);
  });

  // Barre un peu plus sombre dès qu'on fait défiler la page.
  let ticking = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      header.classList.toggle("vx-scrolled", window.scrollY > 8);
      const max = document.documentElement.scrollHeight - window.innerHeight;
      header.style.setProperty("--vx-p", max > 0 ? Math.min(1, window.scrollY / max).toFixed(3) : "0");
      ticking = false;
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
})();
