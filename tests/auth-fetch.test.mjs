import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../auth-fetch.js", import.meta.url), "utf8");
const createAuthenticatedFetch = new Function(src + "\nreturn createAuthenticatedFetch;")();
const api = "https://api.azzo133456.page";
const setup = (fetchImpl, token = "device-token") => {
  let current = token;
  let locked = 0;
  const fetch = createAuthenticatedFetch({
    api, fetchImpl, getToken: () => current,
    onUnauthorized: () => { current = null; locked++; },
    baseUrl: "https://azzo133456.page/index.html",
  });
  return { fetch, setToken: value => { current = value; }, locks: () => locked };
};

test("API requests attach Bearer while preserving method, body and headers", async () => {
  let request;
  const client = setup(async (...args) => { request = args; return new Response("{}"); });
  await client.fetch(api + "/tasks/luzhu", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"id":"1"}' });
  assert.equal(request[1].headers.get("Authorization"), "Bearer device-token");
  assert.equal(request[1].headers.get("Content-Type"), "application/json");
  assert.equal(request[1].method, "POST");
  assert.equal(request[1].body, '{"id":"1"}');
  assert.equal(request[1].cache, undefined, "指定 no-store 會讓瀏覽器連跨網域詢問結果都不記，每個動作多等一趟；不快取由伺服器標頭負責");
});

test("Request inputs preserve headers and accept init overrides", async () => {
  let options;
  const client = setup(async (input, init) => { options = init; return new Response("{}"); });
  await client.fetch(new Request(api + "/lamp/1", { headers: { "X-Test": "original" } }), { headers: { "X-Extra": "new" } });
  assert.equal(options.headers.get("X-Test"), "original");
  assert.equal(options.headers.get("X-Extra"), "new");
  assert.equal(options.headers.get("Authorization"), "Bearer device-token");
});

test("401 locks the app, clears the token and rejects instead of rendering the error as data", async () => {
  let calls = 0;
  const client = setup(async () => { calls++; return new Response("{}", { status: 401 }); });
  await assert.rejects(client.fetch(api + "/tasks/luzhu"), /登入已失效/);
  assert.equal(client.locks(), 1);
  await assert.rejects(client.fetch(api + "/lamp/1"), /請先登入/);
  assert.equal(calls, 1);
});

test("login failures do not trigger the expired-session handler", async () => {
  const client = setup(async () => new Response("{}", { status: 401 }), null);
  assert.equal((await client.fetch(api + "/auth/login", { method: "POST" })).status, 401);
  assert.equal(client.locks(), 0);
});

test("external and static requests never receive a session token", async () => {
  const requests = [];
  const client = setup(async (input, init) => { requests.push(init); return new Response("{}"); });
  for (const url of ["version.json", "https://other.example/", api + ".evil.example/lamp/1"]) await client.fetch(url);
  for (const init of requests) assert.equal(new Headers(init.headers).has("Authorization"), false);
});

test("a stale 401 cannot log out a newly signed-in account", async () => {
  let resolve;
  const client = setup(() => new Promise(r => { resolve = r; }));
  const response = client.fetch(api + "/lamp/1");
  client.setToken("new-session");
  resolve(new Response("{}", { status: 401 }));
  await assert.rejects(response, /登入狀態已變更/);
  assert.equal(client.locks(), 0);
});

test("a stale successful response cannot reveal a previous account's data", async () => {
  let resolve;
  const client = setup(() => new Promise(r => { resolve = r; }));
  const response = client.fetch(api + "/tasks/luzhu");
  client.setToken(null);
  resolve(new Response("[]"));
  await assert.rejects(response, /登入狀態已變更/);
});

test("403 and network errors do not erase a valid session", async () => {
  const forbidden = setup(async () => new Response("{}", { status: 403 }));
  assert.equal((await forbidden.fetch(api + "/admin/users")).status, 403);
  assert.equal(forbidden.locks(), 0);
  const offline = setup(async () => { throw new Error("offline"); });
  await assert.rejects(offline.fetch(api + "/tasks/luzhu"), /offline/);
  assert.equal(offline.locks(), 0);
});
