import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const fetchSrc = readFileSync(new URL("../auth-fetch.js", import.meta.url), "utf8");
const uiSrc = readFileSync(new URL("../auth-ui.js", import.meta.url), "utf8");

function boot({ store, fetchImpl, navigatorStub = {} }) {
  const els = {};
  const el = id => (els[id] ??= {
    id, textContent: "", hidden: false, inert: false, open: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    showModal() { this.open = true; }, close() { this.open = false; },
    reset() {}, addEventListener() {},
  });
  const bodyClasses = new Set();
  const listeners = {};
  const localStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; },
  };
  const document = {
    getElementById: el,
    querySelectorAll: () => [],
    body: { classList: { add: c => bodyClasses.add(c), remove: c => bodyClasses.delete(c), contains: c => bodyClasses.has(c) } },
  };
  const window = {
    fetch: fetchImpl,
    addEventListener: (type, fn) => { listeners[type] = fn; },
    dispatchEvent: () => true,
  };
  const keys = () => Object.keys(store);
  const run = new Function("window", "document", "localStorage", "location", "Event", "Headers", "Object", "navigator",
    fetchSrc + "\n" + uiSrc +
    "\nreturn { LampAuth, validateSession, listeners: null };");
  const api = run.call(null, window, document, localStorage, { href: "https://azzo133456.page/" }, class {}, Headers,
    { ...Object, keys: o => (o === localStorage ? keys() : Object.keys(o)) }, navigatorStub);
  return { ...api, listeners, els, bodyClasses };
}

const admin = { id: 1, username: "王小明", role: "user" };

test("收訊不好時打開 App：不能把人登出，也不能清掉離線清單", async () => {
  const store = { lamp_session: "tok", lamp_user: JSON.stringify(admin), tasklist_yangmei: "[1]" };
  const app = boot({ store, fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  app.listeners.load();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(store.lamp_session, "tok", "離線不能刪掉登入");
  assert.equal(store.tasklist_yangmei, "[1]", "離線清單快照要留著");
  assert.equal(app.LampAuth.user?.username, "王小明", "有快取的使用者就先讓他用");
  assert.equal(app.els.loginModal?.open ?? false, false);
});

test("伺服器說登入失效（401）才登出並清資料", async () => {
  const store = { lamp_session: "tok", lamp_user: JSON.stringify(admin), tasklist_yangmei: "[1]" };
  const app = boot({ store, fetchImpl: async () => new Response(JSON.stringify({ error: "UNAUTHORIZED" }), { status: 401 }) });
  app.listeners.load();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(store.lamp_session, undefined);
  assert.equal(store.tasklist_yangmei, undefined);
  assert.equal(app.LampAuth.user, null);
  assert.equal(app.els.loginModal.open, true);
});

test("第一次用、離線又沒快取：顯示登入框但保留 token", async () => {
  const store = { lamp_session: "tok" };
  const app = boot({ store, fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  app.listeners.load();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(store.lamp_session, "tok");
  assert.equal(app.els.loginModal.open, true);
  assert.match(app.els.loginStatus.textContent, /連不上/);
});

test("登入後要求瀏覽器永久保存資料（避免手機清快取把登入清掉）", async () => {
  let asked = 0;
  const store = { lamp_session: "tok", lamp_user: JSON.stringify(admin) };
  const app = boot({ store, fetchImpl: async () => { throw new TypeError("offline"); },
    navigatorStub: { storage: { persist: async () => { asked++; return true; } } } });
  app.listeners.load();
  await new Promise(r => setTimeout(r, 10));
  assert.ok(asked >= 1);
});
