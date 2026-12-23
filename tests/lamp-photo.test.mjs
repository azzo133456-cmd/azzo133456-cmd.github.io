import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(process.env.PHOTO_SRC || new URL("../lamp-photo.js", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const mapSrc = readFileSync(new URL("../map.js", import.meta.url), "utf8");

const agent = (o = {}) => ({ paired: true, online: true, state: "ok", last_seen: Date.UTC(2026, 11, 22, 2, 32), ...o });

function load(replies = []) {
  const calls = [];
  const apiFetch = async (url, init) => {
    calls.push(`${init?.method || "GET"} ${url.replace("api", "")}${init?.body ? " " + init.body : ""}`);
    const r = replies.shift();
    if (!r) throw new Error("沒有準備這個回應：" + url);
    return { ok: (r.status || 200) < 400, status: r.status || 200, json: async () => r.body, blob: async () => "BLOB" };
  };
  const fn = new Function("window", "API", "apiFetch", "localStorage", "AUTH_TOKEN_KEY", "setTimeout", "URL", "document", "indexedDB",
    src + "\nphotoCache.put = async (...a) => { put.push(a); }; const put = [];\nreturn { photoButton, photoStatus, photoProgressText, fetchLampPhoto, put };");
  const el = () => ({ append() {}, dataset: {} });
  const api = fn({ addEventListener() {} }, "api", apiFetch, {}, "k", f => queueMicrotask(f), { createObjectURL: b => "url:" + b, revokeObjectURL() {} },
    { createElement: el }, null);
  const view = { no: "1309746", closed: false, img: { hidden: true }, note: { append() { this.retry = true; } }, when: {}, again: {} };
  return { ...api, calls, view };
}

test("只有桃園的頁面、正常編號才有照片按鈕（新北、台北會撞號）", () => {
  const { photoButton } = load();
  assert.match(photoButton("1309746", "luzhu"), /openLampPhoto\('1309746'\)/);
  for (const m of ["xinbei", "taipei", "home"]) assert.equal(photoButton("1309746", m), "");
  assert.equal(photoButton("custom_1'", "luzhu"), "");
  assert.match(mapSrc, /photoButton\(String\(id\), mode\)/);
});

test("每一種卡住的原因手機都講得出來，不會只顯示抓取中", () => {
  const { photoStatus } = load();
  const t = (a, job = { status: "pending" }) => photoStatus({ agent: agent(a), job }).text;
  assert.match(t({ paired: false, last_seen: null }), /還沒設定/);
  assert.match(t({ online: false }), /沒連線.*10:32/);
  assert.match(t({ state: "login_required" }), /登入過期/);
  assert.match(t({ state: "blocked" }), /拒絕/);
  assert.match(t({ state: "no_tab" }), /沒有打開/);
  assert.match(t({ silent: true }), /沒有回應/);
  assert.match(t({ state: "stalled" }), /重新整理/);
  assert.match(t({ silent: true }, { status: "working" }), /沒有回應/);
  assert.match(t({}, { status: "working" }), /抓取中/);
  const failed = photoStatus({ agent: agent(), job: { status: "failed", error: "查不到路燈 1" } });
  assert.match(failed.text, /查不到路燈 1/);
  assert.equal(failed.retry, true);
});

test("要照片 → 等電腦 → 顯示，並存進手機", async () => {
  const { fetchLampPhoto, calls, view, put } = load([
    { body: { job: { status: "pending" }, fetched_at: null, agent: agent() } },
    { body: { job: { status: "working" }, fetched_at: null, agent: agent() } },
    { body: { job: null, fetched_at: 1765000000000, agent: agent() } },
    { body: null },
  ]);
  await fetchLampPhoto(view, false);
  assert.equal(calls[0], 'POST /lamp-photos/1309746/request {"force":false}');
  assert.equal(calls.at(-1), "GET /lamp-photos/1309746/image");
  assert.equal(view.img.src, "url:BLOB");
  assert.deepEqual(put, [["1309746", "BLOB", 1765000000000]]);
  assert.equal(view.again.disabled, false);
});

test("重抓：伺服器還留著舊圖時，要等新的，不能把舊圖當成新的", async () => {
  const { fetchLampPhoto, put, view, calls } = load([
    { body: { job: { status: "pending" }, fetched_at: 1, agent: agent() } },
    { body: { job: { status: "working" }, fetched_at: 1, agent: agent() } },
    { body: { job: null, fetched_at: 2, agent: agent() } },
    { body: null },
  ]);
  await fetchLampPhoto(view, true);
  assert.match(calls[0], /"force":true/);
  assert.equal(put[0][2], 2);
});

test("失敗要停下來講原因並給再試一次；連不上也一樣", async () => {
  const a = load([{ body: { job: { status: "failed", error: "查不到路燈" }, agent: agent() } }]);
  await a.fetchLampPhoto(a.view, false);
  assert.match(a.view.note.textContent, /查不到路燈/);
  assert.equal(a.view.note.retry, true);
  assert.equal(a.calls.length, 1);
  const b = load([{ status: 429, body: { message: "已經有 50 支在排隊" } }]);
  await b.fetchLampPhoto(b.view, false);
  assert.match(b.view.note.textContent, /50 支/);
  assert.equal(b.view.again.disabled, false);
});

test("重抓發現沒更新要講明白；失敗後「再試一次」不能偷偷變成重抓", async () => {
  const a = load([{ body: { job: null, fetched_at: 1765000000000, checked_at: 1766000000000, agent: agent() } }, { body: null }]);
  await a.fetchLampPhoto(a.view, true);
  assert.match(a.view.when.textContent, /沒有更新/);
  const src2 = src.match(/b\.onclick = \(\) => fetchLampPhoto\(view, (\w+)\)/);
  assert.equal(src2[1], "force");
  const b = load([{ body: { job: { status: "failed", error: "逾時" }, agent: agent() } }, { body: { job: { status: "failed", error: "逾時" }, agent: agent() } }]);
  let retry;
  b.view.note.append = (br, btn) => { retry = btn; };
  await b.fetchLampPhoto(b.view, false);
  await retry.onclick();
  assert.match(b.calls[1], /"force":false/);
});

test("清單上看得到準備好幾支、哪幾支抓不到、電腦有沒有在抓", () => {
  const { photoProgressText: t } = load();
  assert.equal(t({ total: 0, ready: 0, failed: [], agent: agent() }), null);
  assert.deepEqual(t({ total: 17, ready: 17, failed: [], agent: agent({ online: false }) }), { text: "📷 照片都準備好了（17 支），點了馬上看", warn: false });
  assert.deepEqual(t({ total: 17, ready: 3, failed: [], agent: agent() }), { text: "📷 照片準備好 3／17 支", warn: false });
  assert.match(t({ total: 17, ready: 3, failed: [], agent: agent({ state: "login_required" }) }).text, /登入過期/);
  assert.match(t({ total: 2, saved: 2, ready: 1, failed: [{ lamp_no: "071", error: "查不到路燈" }], agent: agent() }).text, /抓不到 1 支：071（查不到路燈）/);
  assert.match(t({ total: 2, saved: 2, ready: 1, failed: [], agent: agent({ outdated: true }) }).text, /舊版.*重新載入/);
  assert.match(mapSrc, /async function loadAndRenderTasks\(area\) \{\r?\n  showPhotoProgress\(/);
});

test("手機上不顯示照片準備進度，但仍要問伺服器一次（靠它補抓）；電腦照常顯示", async () => {
  const run = async phone => {
    const el = { hidden: true }, calls = [];
    const show = new Function("window", "API", "apiFetch", "document", "setTimeout", "localStorage", src + "\ncleanOldPhotos = async () => {};\nreturn showPhotoProgress;")(
      { addEventListener() {}, matchMedia: () => ({ matches: phone }) }, "api",
      async url => { calls.push(url); return { ok: true, status: 200, json: async () => ({ total: 2, ready: 1, failed: [{ lamp_no: "071", error: "查不到路燈" }], agent: agent({ state: "login_required" }) }) }; },
      { getElementById: () => el, hidden: false }, (f, ms) => { if (ms < 5000) f(); }, { getItem: () => null });
    await show("yangmei", () => true);
    return { hidden: el.hidden, calls };
  };
  assert.deepEqual(await run(true), { hidden: true, calls: ["api/photo-prefetch/yangmei"] });
  assert.deepEqual(await run(false), { hidden: false, calls: ["api/photo-prefetch/yangmei"] });
});

function phoneLoad({ store = {}, saved = {}, onList = [], full = false, fail = false } = {}) {
  const calls = [], rows = new Map(Object.entries(saved));
  const apiFetch = async (url, init) => {
    calls.push(url.replace("api", "") + (init?.body ? " " + init.body : ""));
    if (fail) throw new Error("沒網路");
    return { ok: true, status: 200, blob: async () => new Blob(["x"]), json: async () => ({ lamps: JSON.parse(init.body).lamps.filter(n => onList.includes(n)) }) };
  };
  const api = new Function("window", "API", "apiFetch", "localStorage", "document", "stubRows", "full", src + `
    photoCache.savedAt = async no => stubRows.get(no) ?? 0;
    photoCache.keys = async () => [...stubRows.keys()];
    photoCache.remove = async no => { stubRows.delete(no); };
    photoCache.put = async (no, b, at) => { if (full) return false; stubRows.set(no, at); return true; };
    return { savePhotosToPhone, cleanOldPhotos };`)({ addEventListener() {} }, "api", apiFetch,
    { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = v; } }, {}, rows, full);
  return { ...api, calls, rows, store };
}
const two = [{ lamp_no: "0001", fetched_at: 10 }, { lamp_no: "0002", fetched_at: 20 }];

test("清單照片先存到手機：只下載沒有的或有更新的；關掉開關、離開清單、手機空間滿都不能一直下載", async () => {
  const a = phoneLoad({ saved: { "0001": 10, "0002": 5 } });
  await a.savePhotosToPhone(two, () => true);
  assert.deepEqual(a.calls, ["/lamp-photos/0002/image"]);
  assert.equal(a.rows.get("0002"), 20);
  const off = phoneLoad({ store: { lamp_photo_autosave: "off" } });
  await off.savePhotosToPhone(two, () => true);
  assert.deepEqual(off.calls, []);
  const left = phoneLoad();
  await left.savePhotosToPhone(two, () => false);
  assert.deepEqual(left.calls, []);
  const full = phoneLoad({ full: true });
  await full.savePhotosToPhone(two, () => true);
  assert.equal(full.calls.length, 1);
});

test("每天清一次：只清不在清單上的；沒網路時不能亂清，下次再清", async () => {
  const a = phoneLoad({ saved: { "0001": 1, "0002": 2 }, onList: ["0002"] });
  await a.cleanOldPhotos();
  assert.deepEqual([...a.rows.keys()], ["0002"]);
  await a.cleanOldPhotos();
  assert.equal(a.calls.length, 1, "同一天只清一次");
  const b = phoneLoad({ saved: { "0001": 1 }, fail: true });
  await assert.rejects(b.cleanOldPhotos());
  assert.deepEqual([[...b.rows.keys()], b.store], [["0001"], {}]);
});

test("iPhone：手機裡只能存原始位元組（存 Blob 的話，關掉 App 重開會變破圖）", async () => {
  const rows = new Map();
  const store = { put: r => { rows.set(r.no, r); return {}; }, get: no => ({ result: rows.get(no) }), delete: no => { rows.delete(no); return {}; }, count: () => ({}) };
  const cache = new Function("window", "photoStoreStub", src.replace(/async function photoStore\(mode, fn\) \{/, "async function photoStore(mode, fn) { return fn(photoStoreStub)?.result;") + "\nreturn photoCache;")({ addEventListener() {} }, store);
  await cache.put("1309746", new Blob([new Uint8Array([255, 216, 7])], { type: "image/jpeg" }), 5);
  const saved = rows.get("1309746");
  assert.ok(saved.bytes instanceof ArrayBuffer);
  assert.ok(!Object.values(saved).some(v => v instanceof Blob));
  const hit = await cache.get("1309746");
  assert.deepEqual([...new Uint8Array(await hit.blob.arrayBuffer())], [255, 216, 7]);
  assert.equal(hit.fetched_at, 5);
});

test("手機裡那份打不開，要自動改跟伺服器拿，不能停在破圖", () => {
  assert.match(src, /img\.onerror = async \(\) => \{[\s\S]*?photoCache\.remove\(view\.no\);\s*if \(fromPhone\) return fetchLampPhoto\(view, false\);/);
});

test("版本號一致，不然手機會拿到舊檔", () => {
  const v = JSON.parse(readFileSync(new URL("../version.json", import.meta.url), "utf8")).version;
  assert.match(mapSrc, new RegExp(`APP_VERSION = "${v}"`));
  const used = [...html.matchAll(/\?v=(\d+)/g)].map(m => m[1]);
  assert.ok(used.length >= 5 && used.every(x => x === v), used.join());
  assert.ok(html.indexOf("lamp-photo.js") < html.indexOf("map.js?"));
});
