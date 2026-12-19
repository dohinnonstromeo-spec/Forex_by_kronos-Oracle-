(() => {
  const form = document.querySelector("#admin-invite-form");
  const error = document.querySelector("#admin-invite-error");
  const token = new URLSearchParams(location.search).get("token") || "";

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    const password = String(data.get("password") || "");
    if (password !== String(data.get("confirm") || "")) {
      error.textContent = "Les mots de passe ne correspondent pas.";
      error.hidden = false;
      return;
    }
    try {
      const response = await fetch("/api/admin/invite/accept", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, name: String(data.get("name") || "").trim(), password }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.ok === false) throw new Error(result.error || "Invitation invalide.");
      location.assign("/admin/login");
    } catch (cause) {
      error.textContent = cause.message || "Impossible d’accepter cette invitation.";
      error.hidden = false;
    }
  });
})();
