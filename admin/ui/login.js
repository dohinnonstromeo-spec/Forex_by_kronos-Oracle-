(() => {
  const form = document.querySelector("#admin-login-form");
  const error = document.querySelector("#admin-login-error");
  const codeWrap = document.querySelector("#admin-code-wrap");
  let challenge = "";

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const payload = challenge
      ? { challenge, code: String(data.get("code") || "").trim() }
      : { email: String(data.get("email") || "").trim(), password: String(data.get("password") || "") };
    try {
      const response = await fetch(challenge ? "/api/admin/login/2fa" : "/api/admin/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.ok === false) throw new Error(result.error || "Connexion impossible.");
      if (result.requiresTwoFactor) {
        challenge = result.challenge;
        codeWrap.hidden = false;
        form.elements.code.required = true;
        form.elements.code.focus();
        return;
      }
      location.assign("/command-center/");
    } catch (cause) {
      error.textContent = cause.message || "Connexion impossible.";
      error.hidden = false;
    }
  });
})();
