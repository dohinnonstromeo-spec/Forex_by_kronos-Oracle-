(() => {
  const form = document.querySelector("#admin-login-form");
  const error = document.querySelector("#admin-login-error");
  const emailWrap = document.querySelector("#admin-email-wrap");
  const passwordWrap = document.querySelector("#admin-password-wrap");
  const codeWrap = document.querySelector("#admin-code-wrap");
  const forgotLink = document.querySelector("#admin-forgot-password");
  const backButton = document.querySelector("#admin-back-to-password");
  const submitButton = document.querySelector("#admin-login-submit");
  const subtitle = document.querySelector("#admin-login-subtitle");
  const password = form.elements.password;
  const passwordToggle = document.querySelector("#admin-password-toggle");
  let challenge = "";

  passwordToggle.addEventListener("click", () => {
    const visible = password.type === "password";
    password.type = visible ? "text" : "password";
    passwordToggle.textContent = visible ? "Masquer" : "Afficher";
    passwordToggle.setAttribute("aria-label", visible ? "Masquer le mot de passe" : "Afficher le mot de passe");
    passwordToggle.setAttribute("aria-pressed", String(visible));
  });

  backButton.addEventListener("click", () => {
    challenge = "";
    form.elements.email.required = true;
    password.required = true;
    form.elements.code.required = false;
    form.elements.code.value = "";
    password.value = "";
    password.type = "password";
    passwordToggle.textContent = "Afficher";
    passwordToggle.setAttribute("aria-pressed", "false");
    emailWrap.hidden = false;
    passwordWrap.hidden = false;
    codeWrap.hidden = true;
    forgotLink.hidden = false;
    backButton.hidden = true;
    subtitle.textContent = "Accès réservé aux membres de l’équipe autorisés. Le code 2FA sera demandé uniquement si ce compte l’a activé.";
    submitButton.textContent = "Se connecter";
    error.hidden = true;
    form.elements.email.focus();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const payload = challenge
      ? { challenge, code: String(data.get("code") || "").trim() }
      : { email: String(data.get("email") || "").trim(), password: String(data.get("password") || "") };
    try {
      submitButton.disabled = true;
      const response = await fetch(challenge ? "/api/admin/login/2fa" : "/api/admin/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.ok === false) throw new Error(result.error || "Connexion impossible.");
      if (result.requiresTwoFactor) {
        if (typeof result.challenge !== "string" || !result.challenge) throw new Error("Étape de vérification invalide. Recommence la connexion.");
        challenge = result.challenge;
        emailWrap.hidden = true;
        passwordWrap.hidden = true;
        form.elements.email.required = false;
        password.required = false;
        password.value = "";
        password.type = "password";
        passwordToggle.textContent = "Afficher";
        passwordToggle.setAttribute("aria-pressed", "false");
        codeWrap.hidden = false;
        forgotLink.hidden = true;
        backButton.hidden = false;
        form.elements.code.required = true;
        subtitle.textContent = "Ce compte a activé la double authentification. Saisis le code de ton application pour terminer la connexion.";
        submitButton.textContent = "Vérifier le code";
        submitButton.disabled = false;
        error.hidden = true;
        form.elements.code.focus();
        return;
      }
      location.assign("/command-center/");
    } catch (cause) {
      error.textContent = cause.message || "Connexion impossible.";
      error.hidden = false;
    } finally {
      submitButton.disabled = false;
    }
  });
})();
