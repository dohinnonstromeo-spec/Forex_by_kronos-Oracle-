// Boutons de paiement (page Premium et page Indicateur SMC).
// Lit /api/payments/config pour savoir si un service de paiement est branché :
//  - mode "redirect" : le bouton envoie vers la page de paiement du service ;
//  - mode "manual"   : la commande est enregistrée, des instructions s'affichent
//                      et l'admin active l'accès après vérification.
(() => {
  const buttons = Array.from(document.querySelectorAll("[data-checkout-product]"));
  if (!buttons.length) return;
  const messageBox = document.querySelector("[data-checkout-message]");
  const legacy = document.querySelectorAll("[data-legacy-payment]");
  const checkoutBlocks = document.querySelectorAll("[data-checkout-block]");

  function say(text, isError = false, html = null) {
    if (!messageBox) return;
    messageBox.hidden = false;
    messageBox.classList.toggle("is-error", Boolean(isError));
    if (html) {
      messageBox.replaceChildren(html);
    } else {
      messageBox.textContent = text;
    }
  }

  function loginLinks() {
    const wrap = document.createElement("span");
    wrap.append("Connecte-toi pour continuer : ");
    const login = document.createElement("a");
    login.href = "/login";
    login.textContent = "connexion";
    const sep = document.createTextNode(" ou ");
    const signup = document.createElement("a");
    signup.href = "/signup";
    signup.textContent = "créer un compte";
    wrap.append(login, sep, signup, ". Reviens ensuite sur cette page.");
    return wrap;
  }

  async function requestJson(url, options = {}) {
    try {
      const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {};
      }
      return { status: response.status, data };
    } catch {
      return { status: 0, data: { ok: false, error: "network" } };
    }
  }

  async function startCheckout(button) {
    if (button.disabled) return;
    const product = button.dataset.checkoutProduct;
    const whatsappField = document.querySelector("[data-checkout-whatsapp]");
    const body = { product };
    if (whatsappField && whatsappField.value.trim()) body.whatsapp = whatsappField.value.trim();
    button.disabled = true;
    say("Préparation de ta commande…");
    const { status, data } = await requestJson("/api/payments/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    button.disabled = false;
    if (status === 401) return say("", true, loginLinks());
    if (!data.ok) {
      return say(data.message || "Le paiement est momentanément indisponible. Réessaie dans un instant.", true);
    }
    if (data.mode === "redirect" && typeof data.url === "string" && /^https:\/\//i.test(data.url)) {
      say("Redirection vers la page de paiement sécurisée…");
      window.location.assign(data.url);
      return;
    }
    const box = document.createElement("span");
    box.textContent = data.instructions || "Commande enregistrée.";
    if (data.contact && /^https:\/\//i.test(data.contact)) {
      const link = document.createElement("a");
      link.href = data.contact;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = " Ouvrir WhatsApp";
      box.append(link);
    }
    say("", false, box);
  }

  async function init() {
    const { data } = await requestJson("/api/payments/config");
    if (!data.ok || !data.configured) {
      // Aucun paiement disponible : on garde l'ancien affichage « bientôt disponible ».
      buttons.forEach((button) => {
        button.disabled = true;
        button.textContent = "Bientôt disponible";
      });
      return;
    }
    // Classes CSS (et non l'attribut hidden) : auth.js pilote déjà hidden sur ces
    // blocs selon le plan du membre, les deux scripts ne doivent pas se contredire.
    legacy.forEach((node) => { node.classList.add("is-replaced"); });
    checkoutBlocks.forEach((node) => { node.classList.add("is-active"); });
    const label = data.mode === "manual" ? "Commander" : "Payer maintenant";
    buttons.forEach((button) => {
      button.textContent = button.dataset.checkoutLabel || label;
      button.disabled = false;
      button.addEventListener("click", () => startCheckout(button));
    });
    const prices = new Map((data.products || []).map((item) => [item.id, item]));
    document.querySelectorAll("[data-checkout-price]").forEach((node) => {
      const item = prices.get(node.dataset.checkoutPrice);
      if (!item) return;
      const amount = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 }).format(item.amount);
      node.textContent = `${amount} ${item.currency === "EUR" ? "€" : item.currency === "XOF" ? "FCFA" : item.currency}`;
    });
    followReturn();
  }

  // Retour de la page de paiement : /paiement?commande=ID. Le Premium est activé par
  // le service de paiement (webhook), pas par cette page : on affiche l'état réel.
  async function followReturn() {
    const orderId = new URLSearchParams(window.location.search).get("commande");
    if (!orderId) return;
    say("Paiement reçu ? Vérification en cours…");
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const { status, data } = await requestJson("/api/payments/my-orders");
      if (status === 401) return say("", true, loginLinks());
      const order = (data.orders || []).find((item) => item.id === orderId);
      if (order?.status === "paid") {
        return say("Paiement confirmé. Ton accès est activé : merci !");
      }
      if (order && ["failed", "cancelled"].includes(order.status)) {
        return say("Ce paiement n'a pas abouti. Tu peux relancer une commande.", true);
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    say("Paiement en cours de vérification. Si l'accès n'est pas actif d'ici quelques minutes, contacte-nous avec ton numéro de commande : " + orderId);
  }

  init();
})();
