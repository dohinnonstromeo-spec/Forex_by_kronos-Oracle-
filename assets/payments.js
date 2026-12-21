import { validateIkeepayCheckoutUrl, redactIkeepayCheckoutUrl, describeIkeepayMessage, inlineCheckoutMessage, checkoutFailureKind, classifyIframeLoad } from "/assets/ikeepay-inline.mjs";
import { getUsdXofRate, formatDualCurrencyText, formatUsdPrice, renderDualCurrencyPrice, formatOrderCurrency } from "/assets/currency-display.mjs";

// Boutons de paiement (page Premium et page Indicateur SMC).
// Lit /api/payments/config pour savoir si un service de paiement est branché :
//  - mode "redirect" : le bouton envoie vers la page de paiement du service ;
//  - mode "manual"   : la commande est enregistrée, des instructions s'affichent
//                      et l'admin active l'accès après vérification.
(() => {
  const buttons = Array.from(document.querySelectorAll("[data-checkout-product]"));
  const messageBox = document.querySelector("[data-checkout-message]");
  const legacy = document.querySelectorAll("[data-legacy-payment]");
  const checkoutBlocks = document.querySelectorAll("[data-checkout-block]");
  const promoInput = document.querySelector("[data-promo-code]");
  const promoButton = document.querySelector("[data-promo-apply]");
  const promoResult = document.querySelector("[data-promo-result]");
  const promoBanner = document.querySelector("[data-promo-banner]");
  const trackingPanel = document.querySelector("[data-payment-tracking]");
  const modalRoot = document.querySelector("[data-ikeepay-modal-root]");
  let catalog = new Map();
  let selectedPromoCode = "";
  let trackingRef = "";
  let supportUrl = "";
  let usdXofRate = null;
  let trackingTimer = null;
  let trackingLoading = false;

  function formatMoney(amount, currency) {
    const value = Number(amount);
    if (!Number.isFinite(value)) return "—";
    const code = String(currency || "XOF").toUpperCase();
    if (code === "XOF") {
      const dual = formatDualCurrencyText(value, usdXofRate);
      return `${dual.xof} · ${dual.usdText}`;
    }
    if (code === "USD") return formatUsdPrice(value);
    try { return new Intl.NumberFormat("fr-FR", { style: "currency", currency: code }).format(value); }
    catch { return `${value} ${code}`; }
  }

  // Prix de vente + prix barré (ancien prix, saisi dans l'admin ou prix avant promo) + badge « -x % ».
  function updatePrices(productId, { amount, baseAmount, compareAt, currency }) {
    const id = CSS.escape(productId);
    document.querySelectorAll(`[data-checkout-price="${id}"], [data-catalog-price="${id}"]`).forEach((node) => {
      if (String(currency).toUpperCase() === "XOF") renderDualCurrencyPrice(node, amount, usdXofRate);
      else node.textContent = formatMoney(amount, currency);
    });
    const sale = Number(amount);
    const candidates = [Number(baseAmount), Number(compareAt)].filter((value) => Number.isFinite(value) && value > sale);
    const was = candidates.length ? Math.max(...candidates) : 0;
    document.querySelectorAll(`[data-checkout-original="${id}"], [data-catalog-original="${id}"]`).forEach((node) => {
      if (was && String(currency).toUpperCase() === "XOF") renderDualCurrencyPrice(node, was, usdXofRate);
      else node.textContent = was ? formatMoney(was, currency) : "";
      node.hidden = !was;
    });
    const percent = was ? Math.round((1 - sale / was) * 100) : 0;
    document.querySelectorAll(`[data-price-badge="${id}"]`).forEach((node) => {
      node.textContent = percent >= 1 ? `-${percent} %` : "";
      node.hidden = percent < 1;
    });
    document.querySelectorAll(`[data-pack-line="${id}"]`).forEach((node) => {
      node.textContent = was
        ? `Obtiens le pack à ${formatMoney(sale, currency)} seulement au lieu de ${formatMoney(was, currency)}.`
        : `Pack à ${formatMoney(sale, currency)} seulement.`;
    });
  }

  let activeBox = null;
  function say(text, isError = false, html = null) {
    const box = activeBox || messageBox;
    if (!box) return;
    box.hidden = false;
    box.classList.toggle("is-error", Boolean(isError));
    if (html) {
      box.replaceChildren(html);
    } else {
      box.textContent = text;
    }
  }

  function loginLinks(product) {
    const wrap = document.createElement("span");
    wrap.append("Connecte-toi pour continuer : ");
    const returnPath = product === "smc_license" ? "/indicateur-smc" : "/paiement";
    const makeHref = (path) => {
      const url = new URL(path, window.location.origin);
      url.searchParams.set("return", returnPath);
      url.searchParams.set("checkout", product);
      return url.pathname + url.search;
    };
    const rememberCheckout = () => {
      try { window.sessionStorage.setItem("pendingCheckoutProduct", product); } catch { /* storage can be disabled */ }
    };
    const login = document.createElement("a");
    login.href = makeHref("/login");
    login.textContent = "connexion";
    login.addEventListener("click", rememberCheckout);
    const sep = document.createTextNode(" ou ");
    const signup = document.createElement("a");
    signup.href = makeHref("/signup");
    signup.textContent = "créer un compte";
    signup.addEventListener("click", rememberCheckout);
    wrap.append(login, sep, signup, ". Le paiement reprendra automatiquement après connexion.");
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

  // Chaque produit a sa propre page de suivi : l'indicateur SMC et l'abonnement du site sont deux achats distincts.
  function statusUrl(ref, page) {
    const target = page === "/indicateur-smc" ? "/indicateur-smc" : "/paiement";
    return `${target}?ref=${encodeURIComponent(ref)}`;
  }

  function logCheckoutResponse(status, data) {
    let checkoutTarget = null;
    if (typeof data?.payment_url === "string") {
      try { checkoutTarget = redactIkeepayCheckoutUrl(new URL(data.payment_url)); }
      catch { checkoutTarget = { invalid: true }; }
    }
    console.info("[ikeepay-inline]", JSON.stringify({ event: "checkout-response", httpStatus: status, ok: Boolean(data?.ok), ref: typeof data?.ref === "string" ? data.ref : null, amount: Number.isFinite(Number(data?.amount)) ? Number(data.amount) : null, currency: typeof data?.currency === "string" ? data.currency : null, checkoutTarget }));
  }

  function openInlineCheckout(ref, rawUrl, page, payment = {}) {
    if (String(payment.paymentCurrency || "").toUpperCase() !== "USD" || !Number.isFinite(Number(payment.paymentAmountUsd)) || Number(payment.paymentAmountUsd) <= 0) {
      say("Le montant USD de cette commande n'est pas enregistré. Le paiement est bloqué; réessaie avec une nouvelle commande ou contacte le support avec la référence.", true);
      return;
    }
    const checkoutUrl = validateIkeepayCheckoutUrl(rawUrl);
    if (!checkoutUrl) {
      say(inlineCheckoutMessage("configuration-error", ref), true);
      return;
    }
    if (!modalRoot) return say(inlineCheckoutMessage("configuration-error", ref), true);
    const backdrop = document.createElement("div");
    backdrop.className = "ikeepay-modal-backdrop";
    const dialog = document.createElement("section");
    dialog.className = "ikeepay-modal";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Paiement sécurisé iKeePay");
    const title = document.createElement("h2");
    title.textContent = "Paiement sécurisé iKeePay";
    const amountNotice = document.createElement("p");
    amountNotice.className = "ikeepay-modal-amount";
    const original = Number(payment.amount);
    const billedUsd = Number(payment.paymentAmountUsd);
    amountNotice.textContent = Number.isFinite(billedUsd) && String(payment.paymentCurrency).toUpperCase() === "USD"
      ? `Montant demandé à iKeePay : ${formatUsdPrice(billedUsd)} · prix commercial : ${formatDualCurrencyText(original, usdXofRate).xof}`
      : "Le montant USD n'a pas pu être confirmé; le checkout est fermé par sécurité.";
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "ikeepay-modal-close";
    closeButton.setAttribute("aria-label", "Fermer le paiement");
    closeButton.textContent = "×";
    const frame = document.createElement("iframe");
    frame.src = checkoutUrl.href;
    frame.title = "Formulaire de paiement iKeePay";
    frame.allow = "payment";
    dialog.append(title, amountNotice, closeButton, frame);
    backdrop.append(dialog);
    modalRoot.replaceChildren(backdrop);
    const openedAt = Date.now();
    let loadCount = 0;
    const log = (event, detail = {}) => console.info("[ikeepay-inline]", JSON.stringify({ event, ref, elapsedMs: Date.now() - openedAt, ...detail }));
    log("checkout-opened", { checkoutUrl: redactIkeepayCheckoutUrl(checkoutUrl) });
    const removeListeners = () => {
      window.removeEventListener("message", onMessage);
      frame.removeEventListener("load", onFrameLoad);
      frame.removeEventListener("error", onFrameError);
      closeButton.removeEventListener("click", onUserClose);
    };
    const closeModal = () => {
      modalRoot.replaceChildren();
    };
    const onFrameLoad = () => {
      loadCount += 1;
      log("iframe-load", { load: classifyIframeLoad(loadCount) });
    };
    const onFrameError = () => {
      log("iframe-error", { failure: "network-or-provider-load" });
      removeListeners();
      closeModal();
      say(inlineCheckoutMessage("network-error", ref), true);
    };
    const onUserClose = () => {
      removeListeners();
      closeModal();
      say(inlineCheckoutMessage("user-close", ref));
    };
    const onMessage = async (event) => {
      const message = describeIkeepayMessage(event, frame.contentWindow);
      if (!message.trusted) {
        if (message.sourceMatches || message.origin?.endsWith("ikeepay.com")) log("message-ignored", { origin: message.origin || "invalid", sourceMatches: Boolean(message.sourceMatches), shape: message.shape || "unknown", keys: message.keys || [], fields: message.fields || null, type: message.type || "unknown" });
        return;
      }
      log("message-received", { origin: message.origin, sourceMatches: message.sourceMatches, shape: message.shape, keys: message.keys, fields: message.fields, type: message.type });
      if (message.type === "ikeepay-close") {
        removeListeners();
        closeModal();
        say(inlineCheckoutMessage("provider-close", ref));
        return;
      }
      if (message.type === "ikeepay-success") {
        removeListeners();
        closeModal();
        const claim = await requestJson("/api/payments/claim", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ref }),
        });
        log("client-claim-sent", { httpStatus: claim.status || 0, ok: claim.status >= 200 && claim.status < 300 });
        window.location.assign(statusUrl(ref, page));
      }
    };
    frame.addEventListener("load", onFrameLoad);
    frame.addEventListener("error", onFrameError);
    closeButton.addEventListener("click", onUserClose);
    window.addEventListener("message", onMessage);
    closeButton.focus();
  }

  async function retryCheckout(product) {
    const { status, data } = await requestJson("/api/payments/checkout", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ product }),
    });
    logCheckoutResponse(status, data);
    if (status === 401) return say("", true, loginLinks(product));
    if (!data.ok) return say(inlineCheckoutMessage(checkoutFailureKind(status), data.ref), true);
    if (data.mode === "inline" && data.ref && typeof data.payment_url === "string") return openInlineCheckout(data.ref, data.payment_url, data.page, data);
    if (data.mode === "redirect" && typeof data.url === "string" && /^https:\/\//i.test(data.url)) return window.location.assign(data.url);
    say(data.message || "Cette commande ne peut pas être relancée depuis la page de suivi.", true);
  }

  async function startCheckout(button) {
    if (button.disabled) return;
    const product = button.dataset.checkoutProduct;
    activeBox = button.closest("section")?.querySelector("[data-checkout-message]") || messageBox;
    const body = { product };
    if (selectedPromoCode && product === "premium_monthly") body.promoCode = selectedPromoCode;
    button.disabled = true;
    say("Préparation de ta commande…");
    const { status, data } = await requestJson("/api/payments/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    logCheckoutResponse(status, data);
    button.disabled = false;
    if (status === 401) return say("", true, loginLinks(product));
    if (!data.ok) {
      return say(inlineCheckoutMessage(checkoutFailureKind(status), data.ref), true);
    }
    if (data.mode === "inline" && typeof data.ref === "string" && typeof data.payment_url === "string") {
      openInlineCheckout(data.ref, data.payment_url, data.page, data);
      return;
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
    // Show existing licences even when no payment provider is configured.
    loadMyLicences();
    const [configResult, catalogResult, rateResult] = await Promise.all([
      requestJson("/api/payments/config"),
      requestJson("/api/catalog"),
      getUsdXofRate(),
    ]);
    usdXofRate = rateResult;
    const config = configResult.data;
    if (typeof config.supportUrl === "string" && /^https:\/\//i.test(config.supportUrl)) supportUrl = config.supportUrl;
    const catalogData = catalogResult.data;
    if (!catalogResult.status || !Array.isArray(catalogData.products)) {
      document.querySelectorAll("[data-checkout-price], [data-catalog-price]").forEach((node) => { node.textContent = "Tarif indisponible"; });
      if (messageBox) say("Les tarifs ne sont pas disponibles pour le moment. Réessaie plus tard.", true);
      buttons.forEach((button) => { button.disabled = true; button.textContent = "Tarif indisponible"; });
      return;
    }
    catalog = new Map(catalogData.products.map((item) => [item.id, item]));
    catalog.forEach((item, id) => updatePrices(id, { amount: item.discountedAmount ?? item.amount, baseAmount: item.baseAmount ?? item.amount, compareAt: item.compareAt, currency: item.currency }));
    // Les blocs liés à un produit (ex. le pack) ne s'affichent que si ce produit est en vente.
    document.querySelectorAll("[data-product-section]").forEach((node) => { node.hidden = !catalog.has(node.dataset.productSection); });
    if (promoBanner && catalogData.banner) { promoBanner.textContent = catalogData.banner; promoBanner.hidden = false; }
    const reference = new URLSearchParams(window.location.search).get("ref");
    if (reference && trackingPanel) {
      trackingRef = reference;
      document.querySelectorAll("[data-checkout-block]").forEach((node) => { node.hidden = true; });
      trackingPanel.hidden = false;
      await refreshTracking();
      return;
    }
    if (!config.ok || !config.configured) {
      // Tarifs dynamiques restent visibles même si aucun fournisseur ne permet encore de payer.
      buttons.forEach((button) => {
        button.disabled = true;
        button.textContent = "Paiement indisponible";
      });
      say("Le paiement en ligne n'est pas disponible pour le moment. Écris-nous sur WhatsApp pour commander.", true);
      return;
    }
    // Classes CSS (et non l'attribut hidden) : auth.js pilote déjà hidden sur ces
    // blocs selon le plan du membre, les deux scripts ne doivent pas se contredire.
    legacy.forEach((node) => { node.classList.add("is-replaced"); });
    checkoutBlocks.forEach((node) => { node.classList.add("is-active"); });
    const label = config.mode === "manual" ? "Commander" : "Payer maintenant";
    buttons.forEach((button) => {
      button.textContent = button.dataset.checkoutLabel || label;
      button.disabled = false;
      button.addEventListener("click", () => startCheckout(button));
    });
    followReturn();
    const params = new URLSearchParams(window.location.search);
    const requestedProduct = params.get("checkout");
    let rememberedProduct = "";
    try { rememberedProduct = window.sessionStorage.getItem("pendingCheckoutProduct") || ""; } catch { /* storage can be disabled */ }
    if (requestedProduct && requestedProduct === rememberedProduct) {
      try { window.sessionStorage.removeItem("pendingCheckoutProduct"); } catch { /* storage can be disabled */ }
      params.delete("checkout");
      const query = params.toString();
      window.history.replaceState({}, document.title, `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
      const target = buttons.find((button) => button.dataset.checkoutProduct === requestedProduct && !button.disabled);
      if (target) window.setTimeout(() => target.click(), 0);
    }
  }

  const ORDER_STATUS = { pending: "en attente de paiement", paid: "payée", review: "en vérification", failed: "échouée", cancelled: "annulée" };
  const LICENCE_STATUS = { draft: "en préparation", delivered: "prête", disabled: "désactivée" };

  function trackingElement(tag, text, className = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = text;
    return node;
  }

  function renderTracking(data) {
    if (!trackingPanel) return;
    trackingPanel.replaceChildren();
    trackingPanel.append(trackingElement("p", `Commande ${data.ref}`, "analysis-kicker"));
    trackingPanel.append(trackingElement("p", `Total : ${formatMoney(data.total, data.currency)}`));
    if (Number.isFinite(Number(data.paymentAmountUsd)) && String(data.paymentCurrency).toUpperCase() === "USD") {
      trackingPanel.append(trackingElement("p", `Montant demandé à iKeePay : ${formatUsdPrice(data.paymentAmountUsd)} · taux ${Number(data.exchangeRate).toFixed(6)} USD/XOF · référence BCEAO du ${data.exchangeRateTimestamp ? new Date(data.exchangeRateTimestamp).toLocaleDateString("fr-FR") : "date inconnue"}.`));
    }
    const actions = document.createElement("div");
    actions.className = "ikeepay-tracking-actions";
    if (data.status === "paid") {
      trackingPanel.append(trackingElement("h2", "Paiement confirmé. Merci !"));
      const delivery = data.delivery;
      if (delivery?.kind === "pack") {
        const licence = delivery.licence || {};
        trackingPanel.append(trackingElement("p", delivery.premium?.active ? "Ton accès Premium est actif." : "Ton accès Premium est en cours d'activation."));
        if (delivery.premium?.expiresAt) trackingPanel.append(trackingElement("p", `Accès valable jusqu'au ${delivery.premium.expiresAt}.`));
        trackingPanel.append(trackingElement("p", `Ta licence SMC est ${LICENCE_STATUS[licence.status] || licence.status || "en préparation"}.`));
        if (licence.accountsRequired) trackingPanel.append(trackingElement("p", "Indique tes comptes MT5 dans « Mes commandes et ma licence » pour préparer ton fichier."));
      } else if (delivery?.kind === "smc_license") {
        const state = LICENCE_STATUS[delivery.status] || delivery.status || "en préparation";
        trackingPanel.append(trackingElement("p", `Ta licence est ${state}${delivery.expiresOn ? ` jusqu'au ${delivery.expiresOn}` : ""}.`));
        if (delivery.accountsRequired) trackingPanel.append(trackingElement("p", "Indique tes comptes MT5 dans « Mes commandes et ma licence » pour préparer ton fichier."));
      } else {
        trackingPanel.append(trackingElement("p", delivery?.active ? "Ton accès Premium est actif." : "Ton paiement est confirmé; ton accès est en cours d'activation."));
        if (delivery?.expiresAt) trackingPanel.append(trackingElement("p", `Accès valable jusqu'au ${delivery.expiresAt}.`));
      }
    } else if (["failed", "cancelled"].includes(data.status)) {
      trackingPanel.append(trackingElement("h2", "Le paiement n'a pas abouti."));
      trackingPanel.append(trackingElement("p", "Tu peux réessayer le paiement."));
      const retry = trackingElement("button", "Réessayer", "analysis-submit");
      retry.type = "button";
      retry.addEventListener("click", () => retryCheckout(data.product));
      actions.append(retry);
    } else {
      trackingPanel.append(trackingElement("h2", data.status === "review" ? "Paiement reçu, validation en cours…" : "En attente de confirmation du paiement…"));
      trackingPanel.append(trackingElement("p", data.status === "review"
        ? (data.claimedAt
          ? "Nous avons bien reçu ta déclaration de paiement. Cette page se met à jour toute seule dès que le paiement est confirmé. Tu n'as rien à refaire et tu ne seras pas débité une deuxième fois."
          : "Le paiement est en vérification. Cette page se met à jour toute seule dès la confirmation.")
        : "Dès confirmation, ta commande s'affiche ici. Cette page se met à jour toute seule."));
      trackingPanel.append(trackingElement("p", `Dernière vérification à ${new Date().toLocaleTimeString("fr-FR")}`));
      if (data.payment_url) {
        const resume = trackingElement("button", "Reprendre le paiement", "analysis-submit");
        resume.type = "button";
        resume.addEventListener("click", () => openInlineCheckout(data.ref, data.payment_url, data.page));
        actions.append(resume);
      }
      const verify = trackingElement("button", "Vérifier maintenant", "payment-method-button");
      verify.type = "button";
      verify.addEventListener("click", () => refreshTracking());
      actions.append(verify);
      const whatsApp = document.createElement("a");
      whatsApp.className = "payment-method-button";
      whatsApp.hidden = !supportUrl;
      whatsApp.href = supportUrl ? `${supportUrl}${supportUrl.includes("?") ? "&" : "?"}text=${encodeURIComponent(`Bonjour, je souhaite vérifier le paiement de la commande ${data.ref}.`)}` : "#";
      whatsApp.target = "_blank";
      whatsApp.rel = "noopener noreferrer";
      whatsApp.textContent = "Contacter WhatsApp avec la référence";
      actions.append(whatsApp);
    }
    trackingPanel.append(actions);
  }

  // Vérification toutes les 5 s pendant 3 minutes, puis toutes les 15 s, jusqu'à confirmation ou échec.
  const trackingStartedAt = Date.now();
  let trackingShown = false;
  const trackingDelay = () => (Date.now() - trackingStartedAt < 180000 ? 5000 : 15000);

  async function refreshTracking() {
    if (!trackingRef || trackingLoading) return;
    trackingLoading = true;
    if (trackingTimer) { clearTimeout(trackingTimer); trackingTimer = null; }
    const { status, data } = await requestJson(`/api/payments/status?ref=${encodeURIComponent(trackingRef)}`);
    trackingLoading = false;
    if (status === 401) return say("", true, loginLinks());
    if (status !== 200 || !data.ok) {
      // Erreur passagère (réseau, serveur qui redémarre) : on garde l'affichage actuel et on réessaie.
      if (trackingPanel && !trackingPanel.childElementCount) trackingPanel.replaceChildren(trackingElement("p", data.message || "Impossible de charger le suivi de cette commande. Nouvelle tentative…"));
      if (status !== 404 && status !== 400) trackingTimer = setTimeout(refreshTracking, trackingDelay());
      return;
    }
    const expectedPage = data.page === "/indicateur-smc" ? "/indicateur-smc" : "/paiement";
    if (window.location.pathname.replace(/\.html$/, "") !== expectedPage) {
      window.location.replace(statusUrl(data.ref, data.page));
      return;
    }
    renderTracking(data);
    if (!trackingShown) {
      trackingShown = true;
      trackingPanel?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    }
    if (["pending", "review"].includes(data.status)) trackingTimer = setTimeout(refreshTracking, trackingDelay());
  }

  function field(labelText, name, value, placeholder) {
    const wrap = document.createElement("div");
    const label = document.createElement("label");
    label.textContent = labelText;
    const input = document.createElement("input");
    input.name = name;
    input.value = value || "";
    input.placeholder = placeholder || "";
    input.inputMode = name === "whatsapp" ? "tel" : "numeric";
    label.append(input);
    wrap.append(label);
    return { wrap, input };
  }

  function licenceCard(licence, onSaved) {
    const card = document.createElement("div");
    card.className = "smc-licence-card";
    const title = document.createElement("strong");
    title.textContent = "Licence Advanced SMC Suite";
    const badge = document.createElement("span");
    badge.className = "smc-status";
    badge.textContent = LICENCE_STATUS[licence.status] || licence.status;
    card.append(title, badge);
    const info = document.createElement("p");
    if (licence.status === "delivered") {
      info.textContent = "Ta licence est prête. Tu la reçois sur WhatsApp, avec le guide d'installation.";
    } else if (licence.status === "disabled") {
      info.textContent = "Cette licence est désactivée. Contacte le support.";
    } else if (licence.account1) {
      info.textContent = "Comptes MT5 enregistrés. Ton fichier personnel est en préparation : tu le reçois sur WhatsApp.";
    } else {
      info.textContent = "Paiement reçu. Indique ton ou tes numéros de compte MT5 pour que ton fichier soit préparé.";
    }
    card.append(info);
    if (licence.account1) {
      const accounts = document.createElement("p");
      accounts.textContent = `Comptes MT5 : ${licence.account1}${licence.account2 ? ` et ${licence.account2}` : ""}`;
      card.append(accounts);
    }
    if (licence.status === "draft") {
      const form = document.createElement("form");
      const a1 = field("Compte MT5 n°1", "account1", licence.account1, "ex. 12345678");
      const a2 = field("Compte MT5 n°2 (facultatif)", "account2", licence.account2, "");
      const wa = field("Numéro WhatsApp", "whatsapp", licence.whatsapp, "+229 …");
      const submit = document.createElement("button");
      submit.type = "submit";
      submit.className = "analysis-submit";
      submit.textContent = licence.account1 ? "Mettre à jour mes comptes" : "Envoyer mes comptes";
      const note = document.createElement("div");
      note.setAttribute("role", "status");
      form.append(a1.wrap, a2.wrap, wa.wrap, submit, note);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        submit.disabled = true;
        const { data } = await requestJson("/api/payments/my-licence/accounts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: licence.id, account1: a1.input.value.trim(), account2: a2.input.value.trim(), whatsapp: wa.input.value.trim() }),
        });
        submit.disabled = false;
        if (data.ok) return onSaved();
        const first = data.errors ? Object.values(data.errors)[0] : "";
        note.textContent = first || data.message || "Enregistrement impossible. Réessaie.";
      });
      card.append(form);
    }
    return card;
  }

  async function loadMyLicences() {
    const panel = document.querySelector("[data-my-licences]");
    const list = document.querySelector("[data-my-licences-list]");
    if (!panel || !list) return;
    if (!usdXofRate) usdXofRate = await getUsdXofRate();
    const { status, data } = await requestJson("/api/payments/my-orders");
    if (status !== 200 || !data.ok) return;
    const orders = (data.orders || []).filter((order) => /^(smc_license|pack[-_])/.test(String(order.product)));
    const licences = data.licences || [];
    list.replaceChildren();
    if (!orders.length && !licences.length) {
      const empty = document.createElement("p");
      empty.append("Aucune licence pour l'instant. ");
      const link = document.createElement("a");
      link.href = "/indicateur-smc#licence";
      link.textContent = "Découvrir et acheter la licence MT5";
      empty.append(link);
      list.append(empty);
      panel.hidden = false;
      return;
    }
    licences.forEach((licence) => list.append(licenceCard(licence, loadMyLicences)));
    orders.filter((order) => order.status !== "paid" || !licences.length).forEach((order) => {
      const card = document.createElement("div");
      card.className = "smc-licence-card";
      const date = new Date(order.createdAt);
      const when = Number.isNaN(date.getTime()) ? "" : ` du ${date.toLocaleDateString("fr-FR")}`;
      card.textContent = `Commande ${order.id}${when} : ${formatOrderCurrency(order, usdXofRate)} · ${ORDER_STATUS[order.status] || order.status}.`;
      list.append(card);
    });
    panel.hidden = false;
  }

  if (promoButton && promoInput) {
    promoButton.addEventListener("click", async () => {
      const code = promoInput.value.trim().toUpperCase();
      const productId = "premium_monthly";
      promoButton.disabled = true;
      if (promoResult) { promoResult.hidden = false; promoResult.textContent = "Vérification du code…"; }
      const { status, data } = await requestJson("/api/promo/check", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, product: productId }),
      });
      promoButton.disabled = false;
      if (status !== 200 || !data.ok || !data.valid) {
        selectedPromoCode = "";
        const item = catalog.get(productId);
        if (item) updatePrices(productId, { amount: item.discountedAmount ?? item.amount, baseAmount: item.baseAmount ?? item.amount, compareAt: item.compareAt, currency: item.currency });
        if (promoResult) promoResult.textContent = data.message || "Impossible de vérifier ce code. Réessaie.";
        if (promoBanner) promoBanner.hidden = true;
        return;
      }
      selectedPromoCode = code;
      updatePrices(productId, { amount: data.amount, baseAmount: data.baseAmount, compareAt: data.compareAt, currency: data.currency });
      if (promoResult) promoResult.textContent = "Code appliqué : remise de " + formatMoney(data.discount, data.currency) + ".";
      if (promoBanner) { promoBanner.textContent = data.banner || "Code promotionnel appliqué."; promoBanner.hidden = false; }
    });
    promoInput.addEventListener("input", () => {
      if (promoInput.value.trim().toUpperCase() === selectedPromoCode) return;
      selectedPromoCode = "";
      const item = catalog.get("premium_monthly");
      if (item) updatePrices("premium_monthly", { amount: item.discountedAmount ?? item.amount, baseAmount: item.baseAmount ?? item.amount, compareAt: item.compareAt, currency: item.currency });
      if (promoResult) promoResult.hidden = true;
    });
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
        loadMyLicences();
        return say(/^(smc_license|pack[-_])/.test(String(order.product))
          ? "Paiement confirmé : merci ! Indique tes comptes MT5 dans « Mes commandes et ma licence » pour que ton fichier soit préparé."
          : "Paiement confirmé. Ton accès est activé : merci !");
      }
      if (order && ["failed", "cancelled"].includes(order.status)) {
        return say("Ce paiement n'a pas abouti. Tu peux relancer une commande.", true);
      }
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    say("Paiement en cours de vérification. Si l'accès n'est pas actif d'ici quelques minutes, contacte-nous avec ton numéro de commande : " + orderId);
  }

  if (buttons.length) init();
  else loadMyLicences();
})();
