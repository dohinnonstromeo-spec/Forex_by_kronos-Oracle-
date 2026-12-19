(() => {
  "use strict";

  const allowedPath = (value) => typeof value === "string" && /^\/media\/med_[a-f0-9]{16}$/.test(value);
  const slots = {
    "home.hero": document.querySelector('[data-image-slot="home.hero"]'),
    "brand.logo": document.querySelector('[data-image-slot="brand.logo"]'),
    "smc.banner": document.querySelector('[data-image-slot="smc.banner"]'),
  };

  fetch("/api/site-images", { credentials: "same-origin", headers: { Accept: "application/json" } })
    .then((response) => response.ok ? response.json() : null)
    .then((payload) => {
      const choices = payload?.slots;
      if (!choices || typeof choices !== "object") return;
      for (const [key, element] of Object.entries(slots)) {
        const url = choices[key];
        if (!element || !allowedPath(url)) continue;
        if (element instanceof HTMLImageElement) {
          element.dataset.originalSrc = element.src;
          element.addEventListener("error", () => { element.src = element.dataset.originalSrc; }, { once: true });
          element.src = url;
        } else if (key === "brand.logo") {
          element.textContent = "";
          element.style.backgroundImage = `url("${url}")`;
          element.style.backgroundPosition = "center";
          element.style.backgroundRepeat = "no-repeat";
          element.style.backgroundSize = "contain";
          element.setAttribute("aria-hidden", "true");
        } else {
          element.style.backgroundImage = `linear-gradient(180deg, rgba(10,14,26,.18), rgba(10,14,26,.72)), url("${url}")`;
          element.style.backgroundPosition = "center";
          element.style.backgroundRepeat = "no-repeat";
          element.style.backgroundSize = "cover";
        }
      }
    })
    .catch(() => {});
})();
