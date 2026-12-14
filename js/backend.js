const BACKEND_URL = "https://script.google.com/macros/s/AKfycbxGDM13w848zMqbe4oL9HPvm3I3Ck6q_ZuORg6y3ZHYHUIJSlzWfY7kYWbU5-yTsP5G/exec";
const SESSION_KEY = "auditopme_session";
const USER_KEY = "auditopme_user";

export function getBackendConfig() {
  return {
    url: BACKEND_URL,
    token: sessionStorage.getItem(SESSION_KEY) || "",
    user: sessionStorage.getItem(USER_KEY) || "",
  };
}

export function isLoggedIn() {
  return Boolean(sessionStorage.getItem(SESSION_KEY));
}

export function getLoggedUser() {
  return sessionStorage.getItem(USER_KEY) || "";
}

export async function loginBackend(username, password) {
  const result = await sendRequest("login", {
    username: String(username || "").trim(),
    password: String(password || ""),
  }, { includeSession: false, timeout: 30000 });

  if (!result?.sessionToken) throw new Error("O login não retornou uma sessão válida.");
  sessionStorage.setItem(SESSION_KEY, result.sessionToken);
  sessionStorage.setItem(USER_KEY, result.username || String(username || "").trim());
  return result;
}

export async function logoutBackend() {
  try {
    if (isLoggedIn()) await backendRequest("logout", {}, { timeout: 10000 });
  } catch (_) {
    // A sessão local deve ser encerrada mesmo se o backend estiver indisponível.
  } finally {
    clearBackendSession();
  }
}

export function clearBackendSession() {
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(USER_KEY);
}

export async function backendRequest(action, payload = {}, options = {}) {
  return sendRequest(action, payload, { ...options, includeSession: true });
}

async function sendRequest(action, payload = {}, options = {}) {
  const sessionToken = options.includeSession === false ? "" : sessionStorage.getItem(SESSION_KEY) || "";
  if (options.includeSession !== false && !sessionToken) throw new Error("Faça login para continuar.");

  const requestId = crypto.randomUUID();
  const body = {
    action,
    requestId,
    sessionToken,
    payload,
    client: {
      app: "AuditOPME",
      version: "0.5.7",
      sentAt: new Date().toISOString(),
    },
  };

  await fetch(BACKEND_URL, {
    method: "POST",
    mode: "no-cors",
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: JSON.stringify(body),
  });

  return pollJob(BACKEND_URL, requestId, options.timeout ?? 30000);
}

async function pollJob(url, requestId, timeoutMs) {
  const started = Date.now();
  let lastError = null;

  while (Date.now() - started < timeoutMs) {
    try {
      const job = await jsonpStatus(url, requestId);
      if (job?.state === "done") {
        if (!job.ok) throw new Error(job.error || "O backend recusou a operação.");
        return job.result;
      }
    } catch (error) {
      lastError = error;
    }
    await delay(450);
  }

  if (lastError) throw lastError;
  throw new Error("O Apps Script não respondeu dentro do tempo esperado.");
}

function jsonpStatus(url, requestId) {
  return new Promise((resolve, reject) => {
    const callbackName = `__auditopme_${requestId.replace(/[^a-zA-Z0-9_]/g, "_")}`;
    const script = document.createElement("script");
    const timer = setTimeout(() => cleanup(new Error("Falha ao consultar o status do backend.")), 8000);

    function cleanup(error, value) {
      clearTimeout(timer);
      script.remove();
      try { delete window[callbackName]; } catch (_) { window[callbackName] = undefined; }
      if (error) reject(error);
      else resolve(value);
    }

    window[callbackName] = data => cleanup(null, data);
    script.onerror = () => cleanup(new Error("Não foi possível acessar o Apps Script."));

    const query = new URLSearchParams({
      action: "status",
      requestId,
      callback: callbackName,
      _: String(Date.now()),
    });
    script.src = `${url}?${query.toString()}`;
    document.head.appendChild(script);
  });
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
