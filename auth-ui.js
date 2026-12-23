const AUTH_API = "https://api.azzo133456.page";
const AUTH_TOKEN_KEY = "lamp_session";
const LampAuth = { user: null };
const apiFetch = createAuthenticatedFetch({
  api: AUTH_API,
  fetchImpl: window.fetch.bind(window),
  getToken: () => localStorage.getItem(AUTH_TOKEN_KEY),
  onUnauthorized: () => showLogin("請登入後繼續使用"),
  baseUrl: location.href,
});

function clearTaskStorage() {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("tasklist_")) localStorage.removeItem(key);
  }
}

const AUTH_USER_KEY = "lamp_user";

function cachedUser() {
  try { return JSON.parse(localStorage.getItem(AUTH_USER_KEY) || "null"); } catch { return null; }
}

function showLogin(message = "", keepToken = false) {
  if (!keepToken) {
    localStorage.removeItem(AUTH_TOKEN_KEY);
    localStorage.removeItem(AUTH_USER_KEY);
    clearTaskStorage();
  }
  LampAuth.user = null;
  document.body.classList.add("auth-locked");
  document.getElementById("appContent").inert = true;
  document.getElementById("loginStatus").textContent = message;
  document.querySelectorAll("dialog[open]").forEach(d => { if (d.id !== "loginModal") d.close(); });
  const dialog = document.getElementById("loginModal");
  if (!dialog.open) dialog.showModal();
  document.getElementById("accountName").textContent = "";
  document.querySelectorAll("[data-admin-only]").forEach(el => { el.hidden = true; });
  window.dispatchEvent(new Event("lamp-locked"));
}

function unlockApp(user) {
  localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
  navigator.storage?.persist?.().catch(() => {});
  if (LampAuth.user?.id === user.id && !document.body.classList.contains("auth-locked")) {
    LampAuth.user = user;
    document.querySelectorAll("[data-admin-only]").forEach(el => { el.hidden = user.role !== "admin"; });
    return;
  }
  LampAuth.user = user;
  document.getElementById("accountName").textContent = user.username;
  document.querySelectorAll("[data-admin-only]").forEach(el => { el.hidden = user.role !== "admin"; });
  document.getElementById("appContent").inert = false;
  document.body.classList.remove("auth-locked");
  document.getElementById("loginModal").close();
  document.getElementById("loginForm").reset();
  window.dispatchEvent(new Event("lamp-authenticated"));
}

function setStatus(id, text, ok = false) {
  const el = document.getElementById(id);
  el.textContent = text;
  el.classList.toggle("ok", ok);
}

async function authRequest(path, method = "GET", body) {
  const response = await apiFetch(AUTH_API + path, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) {
    const messages = {
      INVALID_CREDENTIALS: "帳號或密碼不正確",
      LOGIN_LOCKED: "登入失敗次數過多，請於 15 分鐘後再試",
      INVALID_INPUT: "請確認帳號為 1–20 字、密碼至少 6 字",
      INVALID_PASSWORD: "請確認密碼至少 6 字",
      USERNAME_EXISTS: "帳號已存在",
      ADMIN_REQUIRED: "需要管理員權限",
      USER_NOT_FOUND: "找不到帳號",
      LAST_ADMIN: "不能停用或刪除最後一位管理員",
      INTERNAL_ERROR: "伺服器發生錯誤，請稍後再試",
    };
    throw new Error(messages[data.error] || data.error || "操作失敗");
  }
  return data;
}

async function submitLogin(event) {
  event.preventDefault();
  const button = document.getElementById("loginSubmit");
  const status = document.getElementById("loginStatus");
  button.disabled = true;
  status.textContent = "登入中…";
  try {
    const data = await authRequest("/auth/login", "POST", {
      username: document.getElementById("loginUsername").value,
      password: document.getElementById("loginPassword").value,
    });
    localStorage.setItem(AUTH_TOKEN_KEY, data.token);
    clearTaskStorage();
    unlockApp(data.user);
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function logout() {
  try {
    await authRequest("/auth/logout", "POST");
    showLogin("已登出此裝置");
  } catch (error) {
    if (LampAuth.user) document.getElementById("accountStatus").textContent = `登出失敗：${error.message}，請重試`;
  }
}

function openAccount() {
  if (!LampAuth.user) return showLogin();
  document.getElementById("accountStatus").textContent = "";
  document.getElementById("passwordForm").reset();
  window.syncPhotoAutoSave?.();
  openModal("accountModal");
}

async function changePassword(event) {
  event.preventDefault();
  const status = document.getElementById("accountStatus");
  const button = event.submitter;
  button.disabled = true;
  try {
    await authRequest("/auth/change-password", "POST", {
      current_password: document.getElementById("currentPassword").value,
      new_password: document.getElementById("newPassword").value,
    });
    document.getElementById("passwordForm").reset();
    showLogin("密碼已變更，所有裝置已登出，請使用新密碼登入");
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function openUsers() {
  if (LampAuth.user?.role !== "admin") return;
  openModal("usersModal");
  await loadUsers();
}

async function loadUsers() {
  setStatus("usersStatus", "載入中…");
  try {
    const { users } = await authRequest("/admin/users");
    const list = document.getElementById("usersList");
    list.replaceChildren();
    for (const user of users) {
      const row = document.createElement("div");
      row.className = "user-row";
      const name = document.createElement("strong");
      name.textContent = `${user.username} · ${user.role === "admin" ? "管理員" : "使用者"} · ${user.disabled ? "已停用" : "啟用中"}`;
      row.append(name);
      const actions = document.createElement("div");
      actions.className = "auth-actions";
      for (const [label, action] of [["重設密碼", "password"], [user.disabled ? "啟用" : "停用", "toggle"], ["撤銷登入", "revoke"], ["刪除", "delete"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.addEventListener("click", () => manageUser(user, action, button));
        actions.append(button);
      }
      row.append(actions);
      list.append(row);
    }
    setStatus("usersStatus", "");
  } catch (error) {
    setStatus("usersStatus", error.message);
  }
}

async function createUser(event) {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    await authRequest("/admin/users", "POST", {
      username: document.getElementById("createUsername").value,
      password: document.getElementById("createPassword").value,
      role: document.getElementById("createRole").value,
    });
    event.target.reset();
    await loadUsers();
    setStatus("usersStatus", "帳號已建立", true);
  } catch (error) {
    setStatus("usersStatus", error.message);
  } finally {
    button.disabled = false;
  }
}

let resetUser = null;
async function manageUser(user, action, button) {
  if (action === "password") {
    resetUser = user;
    document.getElementById("resetName").textContent = user.username;
    document.getElementById("resetForm").reset();
    setStatus("resetStatus", "");
    return openModal("resetModal");
  }
  const label = action === "delete" ? "刪除帳號" : action === "revoke" ? "撤銷所有裝置登入" : user.disabled ? "啟用帳號" : "停用帳號";
  if (!confirm(`確定要對「${user.username}」${label}？`)) return;
  button.disabled = true;
  try {
    const path = `/admin/users/${user.id}`;
    if (action === "delete") await authRequest(path, "DELETE");
    if (action === "revoke") await authRequest(path + "/revoke-sessions", "POST");
    if (action === "toggle") await authRequest(path, "PATCH", { disabled: !user.disabled });
    if (user.id === LampAuth.user?.id) return showLogin("登入已撤銷，請重新登入");
    await loadUsers();
  } catch (error) {
    setStatus("usersStatus", error.message);
  } finally {
    button.disabled = false;
  }
}

async function resetPassword(event) {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    await authRequest(`/admin/users/${resetUser.id}/reset-password`, "POST", { password: document.getElementById("resetPassword").value });
    event.target.reset();
    closeModal("resetModal");
    if (resetUser.id === LampAuth.user?.id) return showLogin("密碼已重設，請重新登入");
    await loadUsers();
    setStatus("usersStatus", "密碼已重設，該帳號所有裝置已登出", true);
  } catch (error) {
    setStatus("resetStatus", error.message);
  } finally {
    button.disabled = false;
  }
}

async function validateSession() {
  if (!localStorage.getItem(AUTH_TOKEN_KEY)) return showLogin();
  const cached = cachedUser();
  if (cached) unlockApp(cached);
  try {
    const { user } = await authRequest("/auth/me");
    unlockApp(user);
  } catch (error) {
    if (!localStorage.getItem(AUTH_TOKEN_KEY)) return;
    if (!cached) showLogin("連不上伺服器，請確認網路後再試", true);
  }
}

window.addEventListener("load", () => {
  document.getElementById("loginModal").addEventListener("cancel", e => e.preventDefault());
  document.getElementById("loginModal").addEventListener("close", () => {
    if (!LampAuth.user) document.getElementById("loginModal").showModal();
  });
  document.getElementById("loginForm").addEventListener("submit", submitLogin);
  document.getElementById("passwordForm").addEventListener("submit", changePassword);
  document.getElementById("createUserForm").addEventListener("submit", createUser);
  document.getElementById("resetForm").addEventListener("submit", resetPassword);
  validateSession();
});
window.addEventListener("storage", event => {
  if (event.key === AUTH_TOKEN_KEY || event.key === null) {
    document.body.classList.add("auth-locked");
    document.getElementById("appContent").inert = true;
    LampAuth.user = null;
    window.dispatchEvent(new Event("lamp-locked"));
    validateSession();
  }
});
window.addEventListener("pageshow", event => { if (event.persisted) validateSession(); });
