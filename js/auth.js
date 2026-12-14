import { getLoggedUser, isLoggedIn, loginBackend, logoutBackend } from "./backend.js";

const dialog = document.querySelector("#login-dialog");
const form = document.querySelector("#login-form");
const message = document.querySelector("#login-message");
const authStatus = document.querySelector("#auth-status");
const logoutButton = document.querySelector("#logout-button");

function renderAuthState() {
  const logged = isLoggedIn();
  const user = getLoggedUser();

  if (authStatus) {
    authStatus.textContent = logged ? `Usuário: ${user}` : "Não autenticado";
    authStatus.classList.toggle("online", logged);
    authStatus.classList.toggle("offline", !logged);
  }
  if (logoutButton) logoutButton.classList.toggle("hidden", !logged);

  if (!logged && dialog && !dialog.open) dialog.showModal();
}

form?.addEventListener("submit", async event => {
  event.preventDefault();
  const username = form.elements.username.value.trim();
  const password = form.elements.password.value;

  if (!username || !password) {
    showMessage("Informe usuário e senha.", "error");
    return;
  }

  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = "Entrando…";
  showMessage("Validando acesso…", "loading");

  try {
    const result = await loginBackend(username, password);
    showMessage("", "");
    dialog.close();
    renderAuthState();
    window.dispatchEvent(new CustomEvent("auditopme:login", { detail: result }));
  } catch (error) {
    showMessage(error?.message || "Não foi possível entrar.", "error");
  } finally {
    submit.disabled = false;
    submit.textContent = "Entrar";
  }
});

logoutButton?.addEventListener("click", async () => {
  logoutButton.disabled = true;
  try {
    await logoutBackend();
  } finally {
    logoutButton.disabled = false;
    renderAuthState();
    window.dispatchEvent(new CustomEvent("auditopme:logout"));
  }
});

dialog?.addEventListener("cancel", event => {
  event.preventDefault();
});

function showMessage(text, type) {
  if (!message) return;
  message.textContent = text;
  message.className = text ? `login-message ${type || ""}` : "login-message hidden";
}

renderAuthState();
