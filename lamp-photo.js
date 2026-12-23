const PHOTO_MODES = ["luzhu", "yangmei", "paiwai", "lzpaiwai", "ympaiwai", "ymctrl", "tyctrl"];
const PHOTO_CACHE_MAX = 300;

function photoButton(id, mode) {
  return PHOTO_MODES.includes(mode) && /^[0-9A-Za-z]{4,12}$/.test(id) ? `<button onclick="openLampPhoto('${id}')">照片</button>` : "";
}

function photoTime(ms) {
  return new Date(ms).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

function photoAgentProblem(a) {
  if (!a.paired) return { text: "還沒設定代抓電腦。請管理員用辦公室電腦（有裝擴充的 Chrome）打開這個地圖來設定。", warn: true };
  if (!a.online) return { text: `辦公室電腦沒連線（最後連線 ${photoTime(a.last_seen)}）。連上後會自動抓，也可以晚點再看。`, warn: true };
  if (a.state === "login_required") return { text: "辦公室電腦的智能路燈系統登入過期了，請人重新登入，登入後會自動抓。", warn: true };
  if (a.state === "blocked") return { text: "智能路燈系統拒絕連線，已停止代抓。請到辦公室電腦確認。", warn: true };
  if (a.state === "no_tab") return { text: "辦公室電腦沒有打開智能路燈系統，請人打開並登入，之後會自動抓。", warn: true };
  if (a.state === "stalled") return { text: "辦公室電腦的代抓停住了，請到那台電腦把智能路燈系統那一頁重新整理，之後會自動抓。", warn: true };
  if (a.silent) return { text: "辦公室電腦沒有回應，可能是智能路燈系統沒打開或沒登入，請人看一下。恢復後會自動抓。", warn: true };
  return null;
}

function photoStatus(v) {
  if (v.job?.status === "failed") return { text: `抓不到：${v.job.error}`, retry: true };
  return photoAgentProblem(v.agent) || { text: v.job?.status === "working" ? "辦公室電腦抓取中…" : "排隊中…" };
}

function photoDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("lamp_photos", 2);
    r.onupgradeneeded = () => {
      if (r.result.objectStoreNames.contains("photos")) r.result.deleteObjectStore("photos");
      r.result.createObjectStore("photos", { keyPath: "no" }).createIndex("seen", "seen");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function photoStore(mode, fn) {
  const db = await photoDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("photos", mode);
      const req = fn(tx.objectStore("photos"));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
const photoSavedAt = new Map();
// 存原始位元組，不能直接存 Blob：iPhone 關掉 App 重開後，存的 Blob 會變破圖
const photoCache = {
  async get(no) {
    try {
      const hit = await photoStore("readonly", s => s.get(no));
      if (!hit) return null;
      await photoStore("readwrite", s => s.put({ ...hit, seen: Date.now() }));
      return { blob: new Blob([hit.bytes], { type: "image/jpeg" }), fetched_at: hit.fetched_at };
    } catch { return null; }
  },
  async put(no, blob, fetched_at) {
    try {
      const bytes = await blob.arrayBuffer();
      await photoStore("readwrite", s => s.put({ no, bytes, fetched_at, seen: Date.now() }));
      photoSavedAt.set(no, fetched_at);
      await photoStore("readwrite", s => {
        s.count().onsuccess = e => {
          let extra = e.target.result - PHOTO_CACHE_MAX;
          if (extra <= 0) return;
          s.index("seen").openCursor().onsuccess = ev => {
            const c = ev.target.result;
            if (c && extra-- > 0) { c.delete(); c.continue(); }
          };
        };
      });
      return true;
    } catch (e) { console.warn("照片沒辦法存在這支手機：", e); return false; }
  },
  async savedAt(no) {
    if (!photoSavedAt.has(no)) photoSavedAt.set(no, (await photoStore("readonly", s => s.get(no)).catch(() => null))?.fetched_at ?? 0);
    return photoSavedAt.get(no);
  },
  keys() { return photoStore("readonly", s => s.getAllKeys()); },
  remove(no) { photoSavedAt.delete(no); return photoStore("readwrite", s => s.delete(no)).catch(() => {}); },
  clear() { photoSavedAt.clear(); return photoStore("readwrite", s => s.clear()).catch(() => {}); },
};

let photoView = null;

function closeLampPhoto() {
  if (!photoView) return;
  photoView.closed = true;
  if (photoView.url) URL.revokeObjectURL(photoView.url);
  photoView.el.remove();
  photoView = null;
}

function paintPhoto(view, blob, fetchedAt, fromPhone, checkedAt) {
  if (view.closed) return;
  if (view.url) URL.revokeObjectURL(view.url);
  view.url = URL.createObjectURL(blob);
  view.img.onerror = async () => {
    if (view.closed) return;
    view.img.hidden = true;
    await photoCache.remove(view.no);
    if (fromPhone) return fetchLampPhoto(view, false);
    notePhoto(view, { text: "照片打不開。", retry: true });
  };
  view.img.src = view.url;
  view.img.hidden = false;
  view.when.textContent = `${photoTime(fetchedAt)} 抓取${fromPhone ? "（存在手機）" : checkedAt ? "・剛確認過，系統照片沒有更新" : ""}`;
  view.note.hidden = true;
}

function notePhoto(view, { text, warn, retry }, force = false) {
  if (view.closed) return;
  view.note.hidden = false;
  view.note.className = "photo-note" + (warn || retry ? " warn" : "");
  view.note.textContent = text;
  if (retry) {
    const b = document.createElement("button");
    b.textContent = "再試一次";
    b.onclick = () => fetchLampPhoto(view, force);
    view.note.append(document.createElement("br"), b);
  }
}

async function photoJson(path, init) {
  const res = await apiFetch(API + path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || data.error || `HTTP ${res.status}`);
  return data;
}

async function fetchLampPhoto(view, force) {
  const run = view.run = {};
  const active = () => !view.closed && view.run === run;
  view.again.disabled = true;
  const ask = f => photoJson(`/lamp-photos/${view.no}/request`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ force: f }) });
  try {
    notePhoto(view, { text: "跟伺服器要照片…" });
    let v = await ask(force);
    let misses = 0;
    while (active()) {
      if (!v.job && v.fetched_at) {
        const res = await apiFetch(`${API}/lamp-photos/${view.no}/image`);
        if (res.ok) {
          const blob = await res.blob();
          await photoCache.put(view.no, blob, v.fetched_at);
          if (active()) paintPhoto(view, blob, v.fetched_at, false, v.checked_at);
          return;
        }
        v = { ...v, fetched_at: null };
      }
      if (!v.job) {
        if (++misses > 2) throw new Error("照片一直傳不過來，請再試一次");
        v = await ask(false);
        continue;
      }
      notePhoto(view, photoStatus(v), force);
      if (v.job.status === "failed") return;
      v = await photoJson(`/lamp-photos/${view.no}?wait=${v.job.status}`);
    }
  } catch (e) {
    if (active()) notePhoto(view, { text: `要不到照片：${e.message}`, retry: true }, force);
  } finally {
    if (active()) view.again.disabled = false;
  }
}

const PREFETCH_MODES = ["luzhu", "yangmei"];
let progressRun = null;
const isPhone = () => window.matchMedia("(hover: none) and (pointer: coarse)").matches;

function photoProgressText(p) {
  if (!p.total) return null;
  const lines = [p.ready >= p.total ? `📷 照片都準備好了（${p.total} 支），點了馬上看` : `📷 照片準備好 ${p.ready}／${p.total} 支`];
  if (p.failed.length) lines.push(`抓不到 ${p.failed.length} 支：${p.failed.slice(0, 5).map(f => `${f.lamp_no}（${f.error}）`).join("、")}${p.failed.length > 5 ? "…" : ""}`);
  const problem = p.ready + p.failed.length < p.total && photoAgentProblem(p.agent);
  const old = p.ready < p.total && p.agent.outdated;
  if (problem) lines.push(problem.text);
  else if (old) lines.push("辦公室電腦的擴充是舊版，請到 chrome://extensions 重新載入，外勤看照片才不用排隊。");
  return { text: lines.join("\n"), warn: Boolean(problem || old || p.failed.length) };
}

const autoSaveOn = () => localStorage.getItem("lamp_photo_autosave") !== "off";

function syncPhotoAutoSave() {
  document.getElementById("photoAutoSaveRow").hidden = !isPhone();
  const box = document.getElementById("photoAutoSave");
  box.checked = autoSaveOn();
  box.onchange = () => localStorage.setItem("lamp_photo_autosave", box.checked ? "on" : "off");
}

async function savePhotosToPhone(photos, wanted) {
  for (const p of photos || []) {
    while (photoView?.again.disabled) await new Promise(r => setTimeout(r, 500));
    if (!wanted() || !autoSaveOn()) return;
    if (await photoCache.savedAt(p.lamp_no) >= p.fetched_at) continue;
    const res = await apiFetch(`${API}/lamp-photos/${p.lamp_no}/image`);
    if (res.ok && !await photoCache.put(p.lamp_no, await res.blob(), p.fetched_at)) return;
  }
}

async function cleanOldPhotos() {
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Taipei" });
  if (localStorage.getItem("lamp_photo_cleaned") === today) return;
  const saved = await photoCache.keys();
  if (saved.length) {
    const keep = new Set();
    for (let i = 0; i < saved.length; i += 500) {
      const r = await photoJson("/photo-on-list", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lamps: saved.slice(i, i + 500) }) });
      r.lamps.forEach(no => keep.add(no));
    }
    for (const no of saved) if (!keep.has(no)) await photoCache.remove(no);
  }
  localStorage.setItem("lamp_photo_cleaned", today);
}

async function showPhotoProgress(area, isCurrent) {
  const el = document.getElementById("photoProgress");
  const run = progressRun = {};
  el.hidden = true;
  cleanOldPhotos().catch(e => console.warn("舊照片這次沒清成，下次打開再清：", e));
  if (!PREFETCH_MODES.includes(area)) return;
  while (progressRun === run && isCurrent()) {
    let p;
    try { p = await photoJson(`/photo-prefetch/${area}`); } catch { return; }
    // 手機不顯示，但上面那次詢問不能省：伺服器靠它補抓清單上還缺的照片
    if (progressRun !== run || !isCurrent()) return;
    if (isPhone()) {
      if (!autoSaveOn()) return;
      await new Promise(r => setTimeout(r, 1500));
      await savePhotosToPhone(p.photos, () => progressRun === run && isCurrent()).catch(e => console.warn("照片先存到手機沒成功：", e));
      if (p.ready + p.failed.length >= p.total) return;
      await new Promise(r => setTimeout(r, 60000));
      while (document.hidden) await new Promise(r => setTimeout(r, 5000));
      continue;
    }
    const s = photoProgressText(p);
    el.hidden = !s;
    if (s) { el.textContent = s.text; el.className = s.warn ? "warn" : ""; }
    if (p.ready + p.failed.length >= p.total) return;
    await new Promise(r => setTimeout(r, 15000));
  }
}

async function openLampPhoto(no) {
  closeLampPhoto();
  const el = document.createElement("div");
  el.className = "photo-view";
  el.innerHTML = `<div class="photo-bar"><div><b></b><small></small></div><button class="photo-again">重抓</button><button class="photo-close">✕</button></div>
    <div class="photo-note"></div><div class="photo-body"><img alt="路燈照片" hidden></div>`;
  const view = photoView = {
    no, el, closed: false, img: el.querySelector("img"), note: el.querySelector(".photo-note"),
    when: el.querySelector("small"), again: el.querySelector(".photo-again"),
  };
  el.querySelector("b").textContent = `路燈 ${no}`;
  el.querySelector(".photo-close").onclick = closeLampPhoto;
  view.again.onclick = () => fetchLampPhoto(view, true);
  view.img.onclick = () => el.classList.toggle("zoomed");
  document.body.appendChild(el);
  const hit = await photoCache.get(no);
  if (view.closed) return;
  if (hit) paintPhoto(view, hit.blob, hit.fetched_at, true);
  else await fetchLampPhoto(view, false);
}

window.addEventListener("lamp-locked", () => {
  closeLampPhoto();
  if (!localStorage.getItem(AUTH_TOKEN_KEY)) photoCache.clear();
});
