(() => {
  const navLinks = [...document.querySelectorAll(".oracle-links a[href], .home-links a[href]")];
  if (!navLinks.length) return;

  const here = location.pathname.replace(/\/index\.html$/, "/").replace(/(.)\/$/, "$1");
  const pathLinks = [];
  const anchorLinks = new Map();

  navLinks.forEach((link) => {
    const href = link.getAttribute("href");
    if (href.startsWith("#")) {
      const target = document.getElementById(href.slice(1));
      if (target) anchorLinks.set(target, link);
      return;
    }
    let url;
    try {
      url = new URL(href, location.origin);
    } catch {
      return;
    }
    const linkPath = url.pathname.replace(/\/index\.html$/, "/").replace(/(.)\/$/, "$1");
    if (url.hash) {
      // Menu partagé : "/#signaux" pointe vers une section de l'accueil. Sur l'accueil
      // c'est un lien d'ancre (suivi au défilement) ; ailleurs, c'est un lien vers une
      // autre page et il n'est jamais marqué comme page courante.
      if (linkPath === here) {
        const target = document.getElementById(url.hash.slice(1));
        if (target) anchorLinks.set(target, link);
      }
      return;
    }
    if (linkPath === here) pathLinks.push(link);
  });

  // Sur une page à sections suivies au défilement (l'accueil), « Accueil » ne doit pas
  // rester allumé en même temps que la section en cours.
  if (!anchorLinks.size) pathLinks.forEach((link) => link.setAttribute("aria-current", "page"));

  // Scroll-spy for same-page anchor nav (the homepage's #signaux/#intelligence/etc
  // sections) -- highlights whichever section is currently in view as the user scrolls.
  if (anchorLinks.size) {
    const setActive = (target) => {
      anchorLinks.forEach((link, section) => {
        if (section === target) link.setAttribute("aria-current", "page");
        else link.removeAttribute("aria-current");
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible) setActive(visible.target);
      },
      { rootMargin: "-40% 0px -50% 0px", threshold: [0, 0.25, 0.5, 0.75, 1] }
    );
    anchorLinks.forEach((_, section) => observer.observe(section));
  }
})();
