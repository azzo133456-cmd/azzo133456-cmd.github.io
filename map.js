// ─────────────────────────────────────────
// 狀態
// ─────────────────────────────────────────
const API = "https://api.azzo133456.page";

// 目前版本（每次發布新版時連同 index.html 的 ?v= 與 version.json 一起更新）
const APP_VERSION = "105";

// HTML 跳脫：避免地址/編號/名稱含特殊字元時破版或被注入
function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Hash ↔ mode 對照表
const ROUTES = { "": "fullhome", "home": "home", "LZ": "luzhu", "YM": "yangmei", "PW": "paiwai", "LZPW": "lzpaiwai", "YMPW": "ympaiwai", "YC": "ymctrl", "TC": "tyctrl", "XB": "xinbei", "TP": "taipei" };
const HASHES = { fullhome: "", home: "home", luzhu: "LZ", yangmei: "YM", paiwai: "PW", lzpaiwai: "LZPW", ympaiwai: "YMPW", ymctrl: "YC", tyctrl: "TC", xinbei: "XB", taipei: "TP" };

// 有任務清單的模式（共用）
const TASK_MODES = ["luzhu", "yangmei", "paiwai", "lzpaiwai", "ympaiwai", "ymctrl", "tyctrl", "xinbei", "taipei"];
// 智控器模式（只要藍+綠，不顯示 W/K）
const CTRL_MODES  = ["ymctrl"];   // 桃園智控器筆數少，改用蘆竹/楊梅的一般顯示
// 有會勘排程功能的模式
const VISIT_MODES = ["luzhu", "yangmei", "paiwai", "lzpaiwai", "ympaiwai", "xinbei", "taipei"];
// 台北市：獨立資料庫，查詢/加入清單需帶 area=taipei 給後端
const TAIPEI_MODE = "taipei";
let visitListCache = []; // 會勘清單快取，供 locateVisit 依 id 查詢
let mode = "fullhome";
let currentMarker = null;
let customMarkers = [];
let favMarkers = [];
let clusterGroup  = null;   // markercluster 群組
let ctrlClusterCache = {};  // 智控器：已建好的 cluster group 快取（area -> {cg, markers}）

// ─────────────────────────────────────────
// 任務清單（伺服器同步）
// ─────────────────────────────────────────
let taskCache = { luzhu: [], yangmei: [], paiwai: [], lzpaiwai: [], ympaiwai: [], ymctrl: [], tyctrl: [], xinbei: [], taipei: [] }; // 本地快取

// ─────────────────────────────────────────
// 地圖初始化
// ─────────────────────────────────────────
const map = L.map("map", { zoomControl: false, rotate: true, touchRotate: true }).setView([25.033, 121.565], 12);
window.map = map;

L.control.zoom({ position: "bottomleft" }).addTo(map);
L.tileLayer("https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}", {
  maxZoom: 20,
  attribution: "© 國土測繪中心"
}).addTo(map);

window.addEventListener("load", () => {
  setTimeout(() => {
    map.invalidateSize();
    handleRoute();
  }, 200);
  initPanelDrag();

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("service-worker.js").catch(() => {});
  }

  checkForUpdate();
  setInterval(checkForUpdate, 5 * 60 * 1000); // 每 5 分鐘檢查一次新版本
});

// 檢查是否有新版本（version.json），有的話顯示更新提示
async function checkForUpdate() {
  try {
    const res = await apiFetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    const data = await res.json();
    if (data.version && data.version !== APP_VERSION) {
      document.getElementById("updateBanner").style.display = "block";
    }
  } catch {}
}

// ─────────────────────────────────────────
// 任務面板拖曳（改良版）
// ─────────────────────────────────────────
function initPanelDrag() {
  const handle = document.getElementById("panelHandle");
  const panel  = document.getElementById("taskPanel");
  if (!handle || !panel) return;

  const MAX_H      = () => window.innerHeight * 0.92;
  const CLOSE_THRESH = 60;   // px：低於此高度自動關閉

  let dragging = false;
  let startY = 0, startH = 0;

  handle.addEventListener("touchstart", e => {
    dragging = true;
    startY = e.touches[0].clientY;
    startH = panel.offsetHeight;
    panel.classList.add("dragging");
  }, { passive: true });

  document.addEventListener("touchmove", e => {
    if (!dragging) return;
    const dy = startY - e.touches[0].clientY;   // 正 = 往上拉
    panel.style.height = Math.max(0, Math.min(MAX_H(), startH + dy)) + "px";
  }, { passive: true });

  document.addEventListener("touchend", () => {
    if (!dragging) return;
    dragging = false;
    panel.classList.remove("dragging");

    if (panel.offsetHeight < CLOSE_THRESH) {
      panel.style.height = "";
      panel.classList.remove("open");
    }
    // 其他：停在當前高度（不做任何 snap）
  }, { passive: true });
}

// BFCache（上一頁回來）：頁面狀態已完整保留，只在 hash 與當前模式不符時才重建
window.addEventListener("pageshow", (e) => {
  if (!e.persisted) return;   // 非 BFCache 還原由 load 事件負責，不重複建立
  const hash = location.hash.replace(/^#\/?/, "");
  if ((ROUTES[hash] ?? "fullhome") !== mode) handleRoute();
});

window.addEventListener("hashchange", handleRoute);

// ─────────────────────────────────────────
// Hash Router
// ─────────────────────────────────────────
function handleRoute() {
  if (!LampAuth.user) return;
  const hash = location.hash.replace(/^#\/?/, "");
  const newMode = ROUTES[hash] ?? "fullhome";
  switchMode(newMode);
}

// 從 HTML onclick / 程式碼內部呼叫，統一走這裡
function enterMode(newMode) {
  const hash = HASHES[newMode] ?? "";
  const current = location.hash.replace(/^#\/?/, "");
  if (current !== hash) {
    location.hash = hash; // 觸發 hashchange → handleRoute → switchMode
  } else {
    switchMode(newMode);  // hash 沒變（重整同頁）直接切
  }
}

// ─────────────────────────────────────────
// 模式切換
// ─────────────────────────────────────────
function switchMode(newMode) {
  if (!LampAuth.user) return;
  if (newMode !== mode) document.getElementById("taskSearch").value = "";
  mode = newMode;
  clearNearby();
  if (currentMarker && currentMarker._keep) { map.removeLayer(currentMarker); currentMarker = null; }

  const isRegion = TASK_MODES.includes(mode);

  document.getElementById("fullHome").style.display       = mode === "fullhome" ? "flex" : "none";
  document.getElementById("taskListBtn").style.display    = isRegion ? "block" : "none";
  document.getElementById("addLocationBtn").style.display = isRegion ? "inline-block" : "none";
  document.getElementById("backBtn").style.display        = mode !== "fullhome" ? "inline-block" : "none";
  document.getElementById("visitPanelBtn").style.display  = VISIT_MODES.includes(mode) ? "" : "none";

  checkVisitBanner(mode);

  if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup = null; }
  favMarkers.forEach(m => map.removeLayer(m));
  favMarkers = [];
  updateCtrlLabelVisibility();
  setRotationEnabled(!CTRL_MODES.includes(mode));   // 智控器關閉旋轉（少一個重繪來源、避免誤觸）

  closeTaskPanel();

  if (mode === "fullhome") return;
  if (mode === "home")    { map.setView([25.033, 121.565], 12); return; }
  if (mode === "luzhu")   { map.setView([25.012, 121.288], 13); }
  if (mode === "yangmei") { map.setView([24.916, 121.135], 13); }
  if (mode === "paiwai")  { map.setView([24.916, 121.135], 13); }
  if (mode === "lzpaiwai") { map.setView([25.012, 121.288], 13); }
  if (mode === "ympaiwai") { map.setView([24.916, 121.135], 13); }
  if (mode === "ymctrl")  { map.setView([24.916, 121.135], 13); }
  if (mode === "tyctrl")  { map.fitBounds([[24.91, 121.09], [25.115, 121.27]]); }   // 點位分散在大園、觀音、新屋一帶，依螢幕大小框住全部
  if (mode === "xinbei")  { map.fitBounds([[24.67, 121.28], [25.30, 122.01]]); }
  if (mode === "taipei")  { map.setView([25.03, 121.53], 12); }

  loadAndRenderTasks(mode);
}

// ─────────────────────────────────────────
// 任務清單：載入、渲染、面板開關
// ─────────────────────────────────────────
// localStorage 快照（只當「上次看到的畫面」，伺服器永遠是真相來源）
function lsGetTasks(area) {
  try { const s = localStorage.getItem(`tasklist_${area}`); return s ? JSON.parse(s) : null; }
  catch { return null; }
}
function lsSetTasks(area, list) {
  try { localStorage.setItem(`tasklist_${area}`, JSON.stringify(list)); } catch {}
}

// stale-while-revalidate：先用本地快照即時顯示，再背景抓最新、有變才重繪
async function loadAndRenderTasks(area) {
  showPhotoProgress(area, () => mode === area);
  const cached = lsGetTasks(area);
  let shownSig = null;
  if (cached) {
    taskCache[area] = cached;
    renderTaskList(area);
    shownSig = JSON.stringify(cached);
  }

  try {
    const res  = await apiFetch(`${API}/tasks/${area}`);
    const list = await res.json();
    const sig  = JSON.stringify(list);
    lsSetTasks(area, list);            // 更新快照（以伺服器為準）
    if (sig !== shownSig) {            // 與目前畫面不同才重繪
      taskCache[area] = list;
      if (mode === area) renderTaskList(area);   // 期間若已切走就不重繪
    }
  } catch {
    if (!cached) document.getElementById("taskCards").innerHTML = `<p class="task-empty">載入失敗</p>`;
    // 有快照時：保留舊畫面，不顯示失敗（離線可用）
  }
}

// ─────────────────────────────────────────
// 虛擬捲動（智控器專用）
// ─────────────────────────────────────────
const VS_ITEM_H = 90;   // 每張卡片估算高度（px）
const VS_BUFFER = 4;    // 視窗外多渲染幾張

function vsRender(area) {
  const el   = document.getElementById("taskCards");
  const list = filteredTasks(area);
  if (!list.length) {
    el.innerHTML = (taskCache[area] || []).length
      ? `<p class="task-empty">找不到符合的項目</p>`
      : `<p class="task-empty">清單是空的<br>點「自訂＋」或長按地圖加入地點</p>`;
    return;
  }

  const isCtrl = CTRL_MODES.includes(area);
  const colors = isCtrl
    ? TASK_COLORS.filter(c => c.hex === null || c.hex === "#38a169")
    : TASK_COLORS;

  const scrollTop = el.scrollTop;
  const viewH     = el.clientHeight || 400;
  const startIdx  = Math.max(0, Math.floor(scrollTop / VS_ITEM_H) - VS_BUFFER);
  const endIdx    = Math.min(list.length, Math.ceil((scrollTop + viewH) / VS_ITEM_H) + VS_BUFFER);

  if (el._vsStart === startIdx && el._vsEnd === endIdx) return; // 無變化不重繪
  el._vsStart = startIdx;
  el._vsEnd   = endIdx;

  const topPad = startIdx * VS_ITEM_H;
  const botPad = Math.max(0, (list.length - endIdx) * VS_ITEM_H);

  el.innerHTML =
    `<div style="height:${topPad}px"></div>` +
    list.slice(startIdx, endIdx).map(t => buildCardHtml(t, area, colors)).join("") +
    `<div style="height:${botPad}px"></div>`;
}

function buildCardHtml(t, area, colors) {
  // 台北市：清單名稱統一顯示燈牌號碼（沒有燈牌號碼才退回系統 id），跟地圖 marker 一致
  const name      = t.is_custom ? (t.address || t.id)
                   : area === "taipei" ? (t.tag_id || t.id)
                   : t.id;
  const addr      = (!t.is_custom && t.address) ? t.address : "";
  const isCtrl    = CTRL_MODES.includes(area);
  const meta      = isCtrl ? "" :
    area === "taipei"
      ? [t.district, t.village, t.pole_height].filter(Boolean).join("　")
      : [t.watt ? t.watt + "W" : "", t.col ? t.col + "K" : ""].filter(Boolean).join("　");
  const priCls    = t.priority ? " priority" : "";
  const priBtnCls = t.priority ? " active" : "";
  const idSafe    = t.id.replace(/'/g, "\\'");
  const colorGrid = colors.map(c => {
    const isActive = (t.color === c.hex);
    const arg      = c.hex ? `'${c.hex}'` : "null";
    return `<span class="color-dot${isActive ? " active" : ""}" style="background:${c.css}"
      onclick="event.stopPropagation();setTaskColor('${idSafe}',${arg})"></span>`;
  }).join("");
  return `
    <div class="task-card${priCls}" onclick="goToTask('${idSafe}')">
      <span class="task-card-icon">${cardMarkerHtml(displayColor(t), t.priority)}</span>
      <div class="task-card-body">
        <div class="task-card-id">${escapeHtml(name)}</div>
        ${addr ? `<div class="task-card-addr">${escapeHtml(addr)}</div>` : ""}
        ${meta ? `<div class="task-card-meta">${meta}</div>` : ""}
        <div class="task-card-attribution">${escapeHtml(taskAttribution(t))}</div>
      </div>
      <div class="card-right">
        <div class="color-grid">${colorGrid}</div>
        <button class="task-pri-btn${priBtnCls}" onclick="event.stopPropagation();togglePriority('${idSafe}')" title="優先">🚩</button>
        <button class="task-del-btn" onclick="event.stopPropagation();removeFav('${idSafe}')">×</button>
      </div>
    </div>`;
}

// 排外：編號不在主要範圍內的點位，畫面上標成橘色（只改顯示，不寫進資料庫）
const PAIWAI_RANGE = ["0400172", "0400397"];
const PAIWAI_OUT_COLOR = "#dd6b20";
function displayColor(t) {
  if (mode === "paiwai") {
    const n = t.is_custom ? (t.label || "") : t.id;
    const inRange = /^0400\d{3}$/.test(n) && n >= PAIWAI_RANGE[0] && n <= PAIWAI_RANGE[1];
    if (!inRange) return PAIWAI_OUT_COLOR;
  }
  return t.color;
}

function buildMarker(t) {
  const icon  = displayColor(t) ? getColorIcon(displayColor(t)) : t.priority ? getPriorityIcon() : new L.Icon.Default();
  // 台北市：marker 名稱統一顯示燈牌號碼（沒有燈牌號碼才退回系統 id）
  const label = t.is_custom ? (t.label || t.address || t.id)
              : mode === "taipei" ? (t.tag_id || t.id)
              : t.id;
  const m = L.marker([Number(t.lat), Number(t.lng)], { icon });
  m.bindPopup(popupHTML(t, true));
  m.bindTooltip(escapeHtml(label), {
    permanent: true, direction: "bottom", offset: [0, 4],
    className: t.priority ? "task-label task-label-priority" : "task-label"
  });
  return m;
}

// 智控器 marker 分批建立，用 MarkerClusterGroup 聚合（低縮放只渲染幾十個圓，不是 1000+）
async function addCtrlMarkersChunked(area, list) {
  const renderer = L.canvas({ padding: 0.5 });
  const pts = list.filter(t => t.lat && t.lng);
  const CHUNK = 200;

  const cg = L.markerClusterGroup({
    chunkedLoading:          true,
    disableClusteringAtZoom: 15,   // zoom >= 15 就散開成個別路燈點（只在很遠時聚合）
    maxClusterRadius:        50,
    spiderfyOnMaxZoom:       false,
    showCoverageOnHover:     false,
  });

  const tempMarkers = [];

  for (let i = 0; i < pts.length; i += CHUNK) {
    if (mode !== area) return;
    const batch = pts.slice(i, i + CHUNK).map(t => {
      const fillColor = t.color || (t.priority ? "#e53e3e" : "#2A81CB");
      const label = t.is_custom ? (t.label || t.address || t.id) : t.id;
      const m = L.circleMarker([Number(t.lat), Number(t.lng)], {
        renderer, radius: 7, fillColor, color: "#fff", weight: 2, fillOpacity: 1
      });
      m._taskId = t.id;
      m.bindPopup(() => popupHTML(t, true));   // 延遲產生：點擊時才組 HTML，不在載入時建 1000+ 字串
      m.bindTooltip(escapeHtml(label), { permanent: true, direction: "bottom", offset: [0, 4], className: "task-label" });
      tempMarkers.push(m);
      return m;
    });
    cg.addLayers(batch);
    await new Promise(r => setTimeout(r, 0));
  }

  if (mode !== area) return;
  clusterGroup = cg;
  map.addLayer(cg);
  favMarkers = tempMarkers;
  ctrlClusterCache[area] = { cg, markers: tempMarkers };
  updateCtrlLabelVisibility();
}

function renderTaskList(area) {
  const list    = taskCache[area] || [];
  const countEl = document.getElementById("taskCount");
  const cards   = document.getElementById("taskCards");
  const isCtrl  = CTRL_MODES.includes(area);

  countEl.textContent = list.length;

  if (!list.length) {
    cards.innerHTML = `<p class="task-empty">清單是空的<br>點「自訂＋」或長按地圖加入地點</p>`;
    if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup = null; }
    favMarkers.forEach(m => map.removeLayer(m));
    favMarkers = [];
    delete ctrlClusterCache[area];
    return;
  }

  renderTaskCards(area);
  if (isCtrl) {

    // ── 地圖：優先重用已建好的 cluster group（離開回來不必重建 1000+ marker）──
    if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup = null; }
    const cached = ctrlClusterCache[area];
    const sig    = list.filter(t => t.lat && t.lng).map(t => t.id).join("|");
    if (cached && cached.markers.map(m => m._taskId).join("|") === sig) {
      clusterGroup = cached.cg;
      favMarkers   = cached.markers;
      map.addLayer(clusterGroup);
      updateCtrlLabelVisibility();
    } else {
      favMarkers = [];
      addCtrlMarkersChunked(area, list);  // 非同步分批建立並寫入快取
    }

  } else {
    if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup = null; }
    favMarkers.forEach(m => map.removeLayer(m));
    favMarkers = list.filter(t => t.lat && t.lng).map(t => {
      const m = buildMarker(t);
      m.addTo(map);
      return m;
    });
  }
}

function matchTask(t, q) {
  if (!q) return true;
  const hay = [t.id, t.address, t.label, t.added_by].filter(Boolean).join(" ").toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

function filteredTasks(area) {
  const q = (document.getElementById("taskSearch")?.value || "").trim();
  const list = taskCache[area] || [];
  return q ? list.filter(t => matchTask(t, q)) : list;
}

function renderTaskCards(area) {
  const cards = document.getElementById("taskCards");
  if (!(taskCache[area] || []).length) return;
  if (CTRL_MODES.includes(area)) {
    cards._vsArea  = area;
    cards._vsStart = -1;
    cards._vsEnd   = -1;
    cards.scrollTop = 0;
    if (!cards._vsListener) {
      cards._vsListener = () => {
        if (CTRL_MODES.includes(mode)) vsRender(cards._vsArea);
      };
      cards.addEventListener("scroll", cards._vsListener, { passive: true });
    }
    vsRender(area);
    return;
  }
  const shown = filteredTasks(area);
  cards.innerHTML = shown.length
    ? shown.map(t => buildCardHtml(t, area, TASK_COLORS)).join("")
    : `<p class="task-empty">找不到符合的項目</p>`;
}

function goToTask(id) {
  const list = taskCache[mode] || [];
  const t    = list.find(x => x.id === id);
  if (t?.lat && t?.lng) {
    closeTaskPanel();

    let marker;
    if (CTRL_MODES.includes(mode)) {
      marker = favMarkers.find(m => m._taskId === id);
    } else {
      marker = favMarkers.find(m => {
        const ll = m.getLatLng();
        return Math.abs(ll.lat - Number(t.lat)) < 0.00001 &&
               Math.abs(ll.lng - Number(t.lng)) < 0.00001;
      });
    }
    map.setView([Number(t.lat), Number(t.lng)], 18);
    if (marker) setTimeout(() => marker.openPopup(), 300);
  }
}

function toggleTaskPanel() {
  const panel  = document.getElementById("taskPanel");
  const isOpen = panel.classList.contains("open");
  if (isOpen) {
    closeTaskPanel();
  } else {
    panel.classList.add("open");
  }
}

function closeTaskPanel() {
  const panel = document.getElementById("taskPanel");
  panel.style.height = "";          // 清掉拖曳設的 inline height
  panel.classList.remove("open");
}

// ─────────────────────────────────────────
// Popup HTML 模板
// ─────────────────────────────────────────
function popupHTML(t, isFav = false) {
  const { id, address, lat, lng, watt, col } = t;
  const nav = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  const addrEsc = (address || "").replace(/'/g, "\\'");

  // 台北市：欄位與桃園/新北不同（無瓦數/色溫，改顯示行政區/里/分隊/管區代碼/位置屬性/桿高）
  const isTaipei = t.district !== undefined || t.point_id !== undefined;
  if (isTaipei) {
    // 清單/加入用「點位系統編號」當鍵值（唯一），不用燈牌號碼——燈牌號碼可能重複，
    // 用它當鍵會讓兩個不同地點的路燈互相蓋掉彼此，見 popupHTML 上方註解
    const keyId = t.point_id || id;
    const btn = isFav
      ? `<button onclick="removeFav('${keyId}')">刪除</button>`
      : `<button onclick="addFav('${keyId}')">加入清單</button>`;
    return `
      <b>燈牌號碼：</b>${escapeHtml(t.tag_id || "（尚未建置）")}<br>
      <b>點位系統編號：</b>${escapeHtml(t.point_id || id)}<br>
      ${address ? `<b>地點：</b>${escapeHtml(address)}<br>` : ""}
      <b>經緯度：</b>${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}<br>
      <span style="display:inline-flex;gap:12px;flex-wrap:wrap;">
        <span><b>行政區：</b>${escapeHtml(t.district) || "—"}</span>
        <span><b>里：</b>${escapeHtml(t.village) || "—"}</span>
      </span><br>
      <span style="display:inline-flex;gap:12px;flex-wrap:wrap;">
        <span><b>分隊：</b>${escapeHtml(t.squad) || "—"}</span>
        <span><b>管區代碼：</b>${escapeHtml(t.zone_code) || "—"}</span>
      </span><br>
      <span style="display:inline-flex;gap:12px;flex-wrap:wrap;">
        <span><b>位置屬性：</b>${escapeHtml(t.loc_type) || "—"}</span>
        <span><b>桿高：</b>${escapeHtml(t.pole_height) || "—"}</span>
      </span><br>
      <span style="display:inline-flex;gap:8px;margin-top:4px;flex-wrap:wrap;">
        <a href="${nav}" target="_blank" style="background:#1a73e8;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:13px;text-decoration:none;display:inline-flex;align-items:center;">導航</a>
        ${btn}
      </span>
    `;
  }

  const btn = isFav
    ? `<button onclick="removeFav('${id}')">刪除</button>`
    : `<button onclick="addFav('${id}')">加入清單</button>`;
  return `
    <b>路燈編號：</b>${escapeHtml(id)}<br>
    ${address ? `<b>地址：</b>${escapeHtml(address)}<br>` : ""}
    <b>經緯度：</b>${Number(lat).toFixed(6)}, ${Number(lng).toFixed(6)}<br>
    <span style="display:inline-flex;gap:16px;">
      <span><b>瓦數：</b>${watt != null ? watt + " W" : "—"}</span>
      <span><b>色溫：</b>${col  != null ? col  + " K" : "—"}</span>
    </span><br>
    <span style="display:inline-flex;gap:8px;margin-top:4px;flex-wrap:wrap;">
      <a href="${nav}" target="_blank" style="background:#1a73e8;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:13px;text-decoration:none;display:inline-flex;align-items:center;">導航</a>
      <button onclick="openEdit('${id}','${addrEsc}',${lat},${lng},${watt ?? "null"},${col ?? "null"})">編輯</button>
      ${photoButton(String(id), mode)}
      ${btn}
    </span>
  `;
}

// ─────────────────────────────────────────
// 搜尋
// ─────────────────────────────────────────
// 直接把一筆路燈資料放到地圖上（marker + popup）
function showLampData(data) {
  const lat = Number(data.lat), lng = Number(data.lng);
  if (currentMarker) map.removeLayer(currentMarker);
  currentMarker = L.marker([lat, lng]).addTo(map);
  currentMarker.bindPopup(popupHTML(data));
  map.setView([lat, lng], 18);

  if (NEARBY_MODES.includes(mode)) {
    // 有周遭標示的頁面：不自動開資訊框（會蓋住周遭的燈），改在圖標上方直接標編號；
    // 點圖標才看資訊，關掉資訊框圖標也保留
    currentMarker._keep = true;
    currentMarker.bindTooltip(escapeHtml(data.id), {
      permanent: true, direction: "right", offset: [10, -26], className: "nearby-label nearby-center"
    });
  } else {
    setTimeout(() => currentMarker.openPopup(), 300);
  }
  showNearbyLamps(lat, lng, data.id);
}

// ─────────────────────────────────────────
// 搜尋路燈後，順便標出周遭（約 150 公尺內）的路燈編號
// 用後端 /lamps-full/bbox；點周遭的燈可直接查那一盞
// ─────────────────────────────────────────
const NEARBY_MODES  = ["xinbei"];
const NEARBY_RADIUS = 0.0015;   // 度，約 150 公尺
let nearbyLayer = null;

function clearNearby() {
  if (nearbyLayer) { map.removeLayer(nearbyLayer); nearbyLayer = null; }
}

async function showNearbyLamps(lat, lng, centerId) {
  clearNearby();
  if (!NEARBY_MODES.includes(mode) || !isFinite(lat) || !isFinite(lng)) return;
  const area = mode;
  const r = NEARBY_RADIUS;
  try {
    const url = `${API}/lamps-full/bbox?s=${lat - r}&w=${lng - r}&n=${lat + r}&e=${lng + r}`;
    const res = await apiFetch(url);
    if (!res.ok) return;
    const { results } = await res.json();
    if (mode !== area) return;   // 等待期間已切換頁面

    const layer = L.layerGroup();
    for (const l of results || []) {
      if (l.id === centerId) continue;
      const la = Number(l.lat), ln = Number(l.lng);
      if (!isFinite(la) || !isFinite(ln)) continue;
      const abolished = l.abolished === "是";
      const m = L.circleMarker([la, ln], {
        radius: 5, weight: 2, color: "#fff",
        fillColor: abolished ? "#a0aec0" : "#4a5568", fillOpacity: 0.9
      });
      m.bindTooltip(escapeHtml(l.id) + (abolished ? "（廢止）" : ""), {
        permanent: true, direction: "top", offset: [0, -4], className: "nearby-label"
      });
      m.on("click", () => {
        document.getElementById("lampInput").value = l.id;
        searchLamp();
      });
      layer.addLayer(m);
    }
    nearbyLayer = layer.addTo(map);
  } catch {}
}

// 台北市：燈牌號碼／點位系統編號可能對到多筆資料（舊點位刪除後號碼沿用、不同公園各自編號撞號），
// 有多筆候選時列出來讓使用者自己選，而不是自動顯示第一筆
function closeCandidatePicker() {
  const p = document.getElementById("candidatePicker");
  if (p) p.remove();
}

function showCandidatePicker(candidates, keyword) {
  closeCandidatePicker();
  window._lampCandidates = candidates;

  const items = candidates.map((c, i) => `
    <div class="candidate-item" data-idx="${i}" style="padding:8px 10px;border-bottom:1px solid #f0f0f0;cursor:pointer;">
      <div style="font-weight:600;color:#2F4F7F">${escapeHtml(c.tag_id || "（尚未建置燈牌）")}
        <span style="font-weight:400;color:#999;font-size:12px">　點位 ${escapeHtml(c.point_id)}</span></div>
      <div style="font-size:13px;color:#555">${escapeHtml(c.address || "")}</div>
      <div style="font-size:12px;color:#999">${escapeHtml(c.district || "")}${c.village ? "・" + escapeHtml(c.village) : ""}</div>
    </div>`).join("");

  const p = document.createElement("div");
  p.id = "candidatePicker";
  p.style.cssText = "position:fixed;left:50%;top:70px;transform:translateX(-50%);z-index:99999;width:320px;max-width:92vw;max-height:70vh;overflow-y:auto;background:#fff;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.3);padding:12px;font-family:sans-serif;";
  p.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
      <b style="color:#2F4F7F;font-size:14px">找到 ${candidates.length} 筆符合「${escapeHtml(keyword)}」，請選擇</b>
      <button onclick="closeCandidatePicker()" style="border:none;background:none;font-size:18px;cursor:pointer;color:#999;line-height:1;">×</button>
    </div>
    ${items}
  `;
  document.body.appendChild(p);
  p.querySelectorAll(".candidate-item").forEach(el => {
    el.addEventListener("click", () => {
      const idx = Number(el.dataset.idx);
      closeCandidatePicker();
      showLampData(window._lampCandidates[idx]);
    });
  });
}

async function searchLamp() {
  const input = document.getElementById("lampInput");
  const text  = input.value.trim();
  if (!text) return;

  // 先嘗試路燈編號
  try {
    const areaQ = mode === TAIPEI_MODE ? "?area=taipei" : `?mode=${encodeURIComponent(mode)}`;
    const res = await apiFetch(`${API}/lamp/${encodeURIComponent(text)}${areaQ}`);
    if (res.ok) {
      let data = await res.json();
      if (!data.error) {
        input.value = "";
        if (!Array.isArray(data.candidates) && !(Number(data.lat) && Number(data.lng))) {
          const g = await apiFetch(`${API}/geocode?q=${encodeURIComponent(data.address || "")}`);
          if (!g.ok) { alert(`${data.id} 清冊沒有座標，地址也定位失敗：${data.address || ""}`); return; }
          const geo = await g.json();
          data = { ...data, lat: geo.lat, lng: geo.lng, address: `${data.address || ""}（清冊無座標，依地址定位）` };
        }
        if (Array.isArray(data.candidates)) {
          showCandidatePicker(data.candidates, text);
        } else {
          showLampData(data);
        }
        return;
      }
    }
  } catch {}

  // 找不到路燈 → 嘗試地址定位
  try {
    const r2 = await apiFetch(`${API}/geocode?q=${encodeURIComponent(text)}`);
    if (!r2.ok) {
      // 帶出後端回傳的原因（金鑰／額度／查無結果），比只說「失敗」好排查
      let why = "";
      try { const e = await r2.json(); why = e.error || ""; } catch {}
      alert(why ? `查無此路燈編號；${why}` : "查無此路燈編號，地址定位也失敗");
      return;
    }
    const geo = await r2.json();
    input.value = "";
    if (currentMarker) map.removeLayer(currentMarker);
    currentMarker = L.marker([Number(geo.lat), Number(geo.lng)]).addTo(map);
    map.setView([Number(geo.lat), Number(geo.lng)], 17);

    const isRegion = TASK_MODES.includes(mode);
    const addBtn = isRegion
      ? `<button onclick="confirmAddCustom('${text.replace(/'/g,"\\'")}',${geo.lat},${geo.lng})"
          style="padding:6px 14px;background:#2F4F7F;color:#fff;border:none;border-radius:6px;cursor:pointer;margin-top:8px">加入清單</button>`
      : "";
    currentMarker.bindPopup(`
      <div style="text-align:center;min-width:120px">
        <div style="font-weight:600">${escapeHtml(text)}</div>
        ${addBtn}
      </div>
    `);
    setTimeout(() => currentMarker.openPopup(), 300);
  } catch {
    alert("查無此路燈編號");
  }
}

// ＋ 按鈕：把輸入框的文字加入任務清單（地址自動定位）
async function addFromInput() {
  const input = document.getElementById("lampInput");
  const text  = input.value.trim();
  if (!text) return alert("請輸入路燈編號或地址");

  const btn = document.getElementById("addLocationBtn");
  btn.textContent = "…";
  btn.disabled = true;

  try {
    // 先嘗試當路燈編號加入
    const r1     = await apiFetch(`${API}/tasks/${mode}`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ ids: [text] })
    });
    const res1 = await r1.json();

    if (res1.added > 0) {
      // 成功加入路燈
      input.value = "";
      await loadAndRenderTasks(mode);
      toggleTaskPanel();
      return;
    }

    if (res1.ambiguous?.length) {
      // 台北市：這個號碼對到多筆路燈，不能自動選，改用搜尋框查詢後點選要加的那一筆
      alert(`「${text}」對到 ${res1.ambiguous[0].count} 筆不同的路燈，無法自動加入。\n請用上方搜尋框查這個編號，從清單裡點選要加入的那一筆。`);
      return;
    }

    // 找不到路燈編號 → 地址定位預覽
    btn.textContent = "…";
    let geo;
    try {
      const r2 = await apiFetch(`${API}/geocode?q=${encodeURIComponent(text)}`);
      if (!r2.ok) { alert("地址定位失敗，請確認地址是否正確"); return; }
      geo = await r2.json();
    } catch {
      alert("地址定位失敗，請稍後再試");
      return;
    }

    if (!geo?.lat) { alert("找不到此地址"); return; }

    // 在地圖上顯示預覽 marker
    if (currentMarker) map.removeLayer(currentMarker);
    currentMarker = L.marker([Number(geo.lat), Number(geo.lng)]).addTo(map);
    map.setView([Number(geo.lat), Number(geo.lng)], 17);

    const pendingText = text;
    const pendingGeo  = geo;
    currentMarker.bindPopup(`
      <div style="text-align:center;min-width:140px">
        <div style="font-weight:600;margin-bottom:8px">${escapeHtml(pendingText)}</div>
        <button onclick="confirmAddCustom('${pendingText.replace(/'/g,"\\'")}',${pendingGeo.lat},${pendingGeo.lng})"
          style="padding:6px 14px;background:#2F4F7F;color:#fff;border:none;border-radius:6px;cursor:pointer;margin-right:6px">加入清單</button>
        <button onclick="cancelPreview()"
          style="padding:6px 14px;background:#eee;border:none;border-radius:6px;cursor:pointer">取消</button>
      </div>
    `).openPopup();

    input.value = "";
  } catch (e) {
    alert(`❌ ${e.message}`);
  } finally {
    btn.textContent = "＋";
    btn.disabled = false;
  }
}

document.getElementById("lampInput").addEventListener("keydown", e => {
  if (e.key === "Enter") searchLamp();
});

// ─────────────────────────────────────────
// 顯示路燈
// ─────────────────────────────────────────
async function showLamp(id) {
  try {
    const areaQ = mode === TAIPEI_MODE ? "?area=taipei" : `?mode=${encodeURIComponent(mode)}`;
    const res = await apiFetch(`${API}/lamp/${encodeURIComponent(id)}${areaQ}`);
    if (!res.ok) { alert("查無此路燈編號"); return; }
    const data = await res.json();
    if (data.error) { alert("查無此路燈編號"); return; }

    if (Array.isArray(data.candidates)) {
      showCandidatePicker(data.candidates, id);
      return;
    }
    showLampData(data);
  } catch {
    alert("查詢失敗，請稍後再試");
  }
}

// ─────────────────────────────────────────
// 清單管理
// ─────────────────────────────────────────
async function addFav(id) {
  if (!TASK_MODES.includes(mode)) return alert("請先選擇蘆竹或楊梅模式");
  if (taskCache[mode]?.some(t => t.id === id)) return alert("已在清單中");
  const res = await apiFetch(`${API}/tasks/${mode}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id })
  });
  const result = await res.json();
  if (result.ok) {
    await loadAndRenderTasks(mode);
    alert("已加入清單");
  } else {
    alert(`❌ ${result.error}`);
  }
}

async function removeFav(id) {
  if (!TASK_MODES.includes(mode)) return;
  const t = taskCache[mode]?.find(x => x.id === id);
  const name = t ? (t.is_custom ? (t.label || t.address || id) : id) : id;
  if (!confirm(`確定從清單移除「${name}」？`)) return;
  taskCache[mode] = (taskCache[mode] || []).filter(t => t.id !== id);

  if (CTRL_MODES.includes(mode)) {
    // 只移除單一 marker，不全量重繪
    const marker = favMarkers.find(m => m._taskId === id);
    if (marker && clusterGroup) clusterGroup.removeLayer(marker);
    favMarkers = favMarkers.filter(m => m._taskId !== id);
    if (ctrlClusterCache[mode]) ctrlClusterCache[mode].markers = favMarkers;
    document.getElementById("taskCount").textContent = taskCache[mode].length;
    vsRender(mode);
  } else {
    renderTaskList(mode);
  }

  lsSetTasks(mode, taskCache[mode]);
  const area = mode;
  apiFetch(`${API}/tasks/${area}/${encodeURIComponent(id)}`, { method: "DELETE" })
    .then(r => r.json())
    .then(d => { if (d.batch) showUndoToast(`已移除 ${name}`, area, d.batch); })
    .catch(() => {});
}

// 刪除後畫面底部顯示「復原」，10 秒內可整批還原（伺服器回收桶保留 30 天）
let undoTimer = null;
function showUndoToast(text, area, batch) {
  let el = document.getElementById("undoToast");
  if (!el) {
    el = document.createElement("div");
    el.id = "undoToast";
    document.body.appendChild(el);
  }
  el.innerHTML = `<span>${escapeHtml(text)}</span><button>復原</button>`;
  el.style.display = "flex";
  el.querySelector("button").onclick = async () => {
    el.style.display = "none";
    clearTimeout(undoTimer);
    try {
      const r = await apiFetch(`${API}/tasks/${area}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batch })
      });
      const d = await r.json();
      if (!r.ok) { alert(d.error || "復原失敗"); return; }
      if (mode === area) await loadAndRenderTasks(area);
    } catch { alert("復原失敗，請檢查網路"); }
  };
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => { el.style.display = "none"; }, 10000);
}


function setTaskColor(id, hex) {
  if (!TASK_MODES.includes(mode)) return;
  const task = taskCache[mode]?.find(t => t.id === id);
  if (!task) return;
  task.color = hex;

  if (CTRL_MODES.includes(mode)) {
    const marker = favMarkers.find(m => m._taskId === id);
    if (marker) marker.setStyle({ fillColor: hex || (task.priority ? "#e53e3e" : "#2A81CB") });
    vsRender(mode);
  } else {
    renderTaskList(mode);
  }

  lsSetTasks(mode, taskCache[mode]);
  apiFetch(`${API}/tasks/${mode}/${encodeURIComponent(id)}/color`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ color: hex })
  });
}

async function togglePriority(id) {
  if (!TASK_MODES.includes(mode)) return;
  const task = taskCache[mode]?.find(t => t.id === id);
  if (!task) return;
  task.priority = task.priority ? 0 : 1;
  taskCache[mode].sort((a, b) => (b.priority || 0) - (a.priority || 0) || 0);

  if (CTRL_MODES.includes(mode)) {
    const marker = favMarkers.find(m => m._taskId === id);
    if (marker) marker.setStyle({ fillColor: task.color || (task.priority ? "#e53e3e" : "#2A81CB") });
    vsRender(mode);
  } else {
    renderTaskList(mode);
  }

  lsSetTasks(mode, taskCache[mode]);
  apiFetch(`${API}/tasks/${mode}/${encodeURIComponent(id)}/priority`, { method: "PATCH" });
}

function cancelPreview() {
  if (currentMarker) { map.removeLayer(currentMarker); currentMarker = null; }
}

async function confirmAddCustom(label, lat, lng) {
  const res    = await apiFetch(`${API}/tasks/${mode}/custom`, {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify({ label, lat: String(lat), lng: String(lng) })
  });
  const result = await res.json();
  if (currentMarker) { map.removeLayer(currentMarker); currentMarker = null; }
  if (result.ok) {
    await loadAndRenderTasks(mode);
    toggleTaskPanel();
  } else {
    alert(`❌ ${result.error}`);
  }
}

async function clearAllTasks() {
  if (!TASK_MODES.includes(mode)) return;
  const count = taskCache[mode]?.length || 0;
  if (!count) return;
  // 只按「確定」太容易誤觸，改成要輸入筆數才會清空
  const typed = prompt(`即將清空全部 ${count} 筆任務。
確定要清空的話，請輸入數字 ${count}：`);
  if (typed === null) return;
  if (typed.trim() !== String(count)) { alert("輸入的數字不符，已取消清空"); return; }

  const area = mode;
  const res  = await apiFetch(`${API}/tasks/${area}`, { method: "DELETE" });
  const data = await res.json().catch(() => ({}));
  await loadAndRenderTasks(area);
  if (data.batch) showUndoToast(`已清空 ${data.count} 筆`, area, data.batch);
}

// ─────────────────────────────────────────
// 會勘排程（site_visits：日期+時間+地點+備註，與路燈無關）
// ─────────────────────────────────────────
// 一律用台灣時區判斷「今天/明天/現在幾點」，與後端 taiwanDateTime() 對齊
// （裝置時區設錯或人在國外時，本地時間會跟後端算出不同的日期）
function taiwanParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  const p = {};
  for (const x of fmt.formatToParts(date)) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function todayStr(offsetDays = 0) {
  return taiwanParts(new Date(Date.now() + offsetDays * 86400000)).date;
}

function taiwanNowTime() { return taiwanParts().time; }   // HH:MM

// ─────────────────────────────────────────
// 會勘框縮放：右下角握把可自由拖曳，尺寸記在 localStorage
// 用 Pointer Events，滑鼠與觸控走同一套
// ─────────────────────────────────────────
const VISIT_SIZE_KEY = "visitBoxSize";
const VISIT_MIN_W = 280, VISIT_MIN_H = 220;

function visitMaxW() { return window.innerWidth  * 0.96; }
function visitMaxH() { return window.innerHeight * 0.92; }

function applyVisitSize() {
  const box = document.getElementById("visitBox");
  if (!box) return;
  let saved;
  try { saved = JSON.parse(localStorage.getItem(VISIT_SIZE_KEY) || "null"); } catch { saved = null; }
  if (!saved) return;
  // 存的尺寸可能來自另一支裝置或轉向前，套用時重新夾在目前視窗範圍內
  box.style.width     = Math.max(VISIT_MIN_W, Math.min(visitMaxW(), saved.w)) + "px";
  box.style.height    = Math.max(VISIT_MIN_H, Math.min(visitMaxH(), saved.h)) + "px";
  box.style.maxWidth  = "96vw";
  box.style.maxHeight = "92vh";
}

function initVisitResize() {
  const handle = document.getElementById("visitResize");
  const box    = document.getElementById("visitBox");
  if (!handle || !box || handle._bound) return;
  handle._bound = true;

  let startX = 0, startY = 0, startW = 0, startH = 0;

  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    startX = e.clientX; startY = e.clientY;
    startW = box.offsetWidth; startH = box.offsetHeight;
    box.classList.add("resizing");
    // 拖曳期間解除 max-* 限制，否則會被 88vh 卡住拉不大
    box.style.maxWidth  = "96vw";
    box.style.maxHeight = "92vh";
  });

  handle.addEventListener("pointermove", (e) => {
    if (!box.classList.contains("resizing")) return;
    const w = Math.max(VISIT_MIN_W, Math.min(visitMaxW(), startW + (e.clientX - startX)));
    const h = Math.max(VISIT_MIN_H, Math.min(visitMaxH(), startH + (e.clientY - startY)));
    box.style.width  = w + "px";
    box.style.height = h + "px";
  });

  const end = () => {
    if (!box.classList.contains("resizing")) return;
    box.classList.remove("resizing");
    try {
      localStorage.setItem(VISIT_SIZE_KEY,
        JSON.stringify({ w: box.offsetWidth, h: box.offsetHeight }));
    } catch {}
  };
  handle.addEventListener("pointerup", end);
  handle.addEventListener("pointercancel", end);
}

// 彈出視窗：原生 <dialog>（返回鍵／返回手勢／Esc 會關閉，背後地圖不會被誤觸）
function openModal(id) {
  if (!LampAuth.user) return showLogin();
  const d = document.getElementById(id);
  if (d.open) return;
  d.showModal();
  d.focus({ preventScroll: true });   // 焦點停在視窗本身，手機不會一打開就跳出鍵盤
}
function closeModal(id) {
  const d = document.getElementById(id);
  if (d.open) d.close();
}

// Excel 元件（約 900KB）只在匯入時才下載，不拖慢每次開頁
let xlsxLoading = null;
function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return xlsxLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
    s.onload  = () => resolve(window.XLSX);
    s.onerror = () => { xlsxLoading = null; s.remove(); reject(new Error("Excel 元件載入失敗，請檢查網路")); };
    document.head.appendChild(s);
  });
}

async function openVisitModal() {
  if (!VISIT_MODES.includes(mode)) return;
  openModal("visitModal");
  document.getElementById("visitStatus").textContent = "";
  applyVisitSize();
  initVisitResize();
  initVisitPasteZone();
  updatePushButtonLabel();
  await renderVisitList();
}

// 截圖貼上區：點擊後按 Ctrl+V 直接貼上剪貼簿圖片做 OCR
function initVisitPasteZone() {
  const zone = document.getElementById("visitPasteZone");
  if (zone._bound) return;
  zone._bound = true;
  zone.addEventListener("paste", (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        handleVisitOcr(item.getAsFile());
        return;
      }
    }
    // 沒有圖片時，嘗試直接解析貼上的純文字（例：複製自公文的會勘事由/時間/地點）
    const text = e.clipboardData?.getData("text/plain");
    if (text && text.trim()) {
      e.preventDefault();
      applyOcrResult(text);
    }
  });
}

// 會勘清單分組：今天 / 明天 / 接下來 7 天 / 更晚
// 過期的（visit_date < today）後端在 GET 時就清掉了，這裡只會看到今天以後的
function visitGroup(dayDiff) {
  if (dayDiff <= 0) return { key: "today",  label: "今天", bar: "#d64545", labelColor: "#c0392b" };
  if (dayDiff === 1) return { key: "tomorrow", label: "明天", bar: "#e8930c", labelColor: "#b5730a" };
  if (dayDiff <= 7)  return { key: "week",  label: "接下來 7 天", bar: "#b9c2d4", labelColor: "#8a93a5" };
  return { key: "later", label: "更晚", bar: "#e8edf6", labelColor: "#a0a8b8" };
}

// 相對時間：越近講得越精確，遠的只講還有幾天
function visitRelative(dayDiff, time, nowMin) {
  if (dayDiff === 0) {
    if (!time) return { text: "未定時間", past: false };
    const mins = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) - nowMin;
    if (mins < 0)  return { text: "已過", past: true };
    if (mins < 60) return { text: `${mins} 分鐘後`, past: false };
    return { text: `${Math.floor(mins / 60)} 小時後`, past: false };
  }
  if (dayDiff === 1) return { text: "明天", past: false };
  return { text: `還有 ${dayDiff} 天`, past: false };
}

async function renderVisitList() {
  const listEl = document.getElementById("visitList");
  listEl.innerHTML = `<p style="text-align:center;color:#aaa;font-size:13px;padding:8px 0">載入中...</p>`;
  try {
    const res  = await apiFetch(`${API}/visits/${mode}`);
    const list = await res.json();
    visitListCache = list;
    if (!list.length) {
      listEl.innerHTML = `<p style="text-align:center;color:#aaa;font-size:13px;padding:8px 0">尚無排程</p>`;
      return;
    }

    const today  = todayStr(0);
    const nowMin = Number(taiwanNowTime().slice(0, 2)) * 60 + Number(taiwanNowTime().slice(3, 5));
    const dayOf  = d => Math.round(
      (Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000
    );

    // 依日期+時間排序後分組（後端已排過，這裡保險再排一次）
    const sorted = [...list].sort((a, b) =>
      (a.visit_date + (a.visit_time || "99:99")).localeCompare(b.visit_date + (b.visit_time || "99:99"))
    );

    const groups = new Map();
    for (const v of sorted) {
      const diff = dayOf(v.visit_date);
      const g = visitGroup(diff);
      if (!groups.has(g.key)) groups.set(g.key, { ...g, items: [] });
      groups.get(g.key).items.push({ v, diff });
    }

    listEl.innerHTML = [...groups.values()].map(g => `
      <div style="font-size:12px;color:${g.labelColor};margin:10px 0 6px;">${g.label}</div>
      ${g.items.map(({ v, diff }) => {
        const rel = visitRelative(diff, v.visit_time, nowMin);
        // 主標一律「月/日（週X）時:分」，日期不能被相對時間取代
        const wd = ["日", "一", "二", "三", "四", "五", "六"][new Date(`${v.visit_date}T00:00:00`).getDay()];
        const head = `${Number(v.visit_date.slice(5, 7))}/${Number(v.visit_date.slice(8, 10))}（${wd}）`
          + (v.visit_time ? `　${v.visit_time}` : "");
        const dim = rel.past ? "opacity:.5;" : "";
        return `
        <div style="display:flex;align-items:center;gap:8px;padding:12px 12px;background:#fff;border:1.5px solid #e8edf6;border-left:4px solid ${g.bar};border-radius:0;margin-bottom:8px;${dim}">
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap">
              <span style="font-size:16px;font-weight:700;color:#2F4F7F">${escapeHtml(head)}</span>
              <span style="font-size:12px;color:${rel.past ? "#999" : g.labelColor}">${escapeHtml(rel.text)}</span>
            </div>
            <div style="font-size:14px;color:#444;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(v.label)}</div>
            ${v.note ? `<div class="visit-note" onclick="event.stopPropagation();this.classList.toggle('open')" title="點一下展開／收合">${escapeHtml(v.note)}</div>` : ""}
          </div>
          <button class="task-pri-btn active" onclick="locateVisit(${v.id})" title="定位">📍</button>
          <button onclick="deleteVisit(${v.id})" title="刪除"
            style="border:none;background:transparent;color:#c8cedb;font-size:15px;cursor:pointer;padding:2px 4px;line-height:1">×</button>
        </div>`;
      }).join("")}
    `).join("");
  } catch {
    listEl.innerHTML = `<p style="text-align:center;color:#c00;font-size:13px;padding:8px 0">載入失敗</p>`;
  }
}

// 點擊會勘排程的「📍」：將該地點地址送去定位，並把地圖移動到該位置
async function locateVisit(id) {
  const v = visitListCache.find(x => x.id === id);
  if (!v) return;
  const label = v.label;
  try {
    let lat, lng;

    if (v.lat != null && v.lng != null) {
      // 已記住座標 → 直接用，不再打 Geocoding
      lat = Number(v.lat);
      lng = Number(v.lng);
    } else {
      // 地點文字若已內含座標（例如「...（24.996214, 121.322952）」），直接使用
      const coordMatch = label.match(/([\d.]+)\s*,\s*([\d.]+)/);
      if (coordMatch) {
        lat = Number(coordMatch[1]);
        lng = Number(coordMatch[2]);
      } else {
        const res = await apiFetch(`${API}/geocode?q=${encodeURIComponent(label)}`);
        if (!res.ok) { alert("地址定位失敗，請確認地點是否正確"); return; }
        const geo = await res.json();
        if (!geo?.lat) { alert("找不到此地點"); return; }
        lat = Number(geo.lat);
        lng = Number(geo.lng);
      }

      // 寫回伺服器並更新快取，下次按📍直接讀，不再消耗 Geocoding 額度
      v.lat = String(lat);
      v.lng = String(lng);
      apiFetch(`${API}/visits/${mode}/${id}/coords`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lat, lng })
      }).catch(() => {});
    }

    const nav = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
    closeModal("visitModal");
    if (currentMarker) map.removeLayer(currentMarker);
    currentMarker = L.marker([lat, lng]).addTo(map)
      .bindPopup(`
        <b>${escapeHtml(label)}</b><br>
        <a href="${nav}" target="_blank" style="background:#1a73e8;color:#fff;border:none;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:13px;text-decoration:none;display:inline-flex;align-items:center;margin-top:4px;">導航</a>
      `);
    map.setView([lat, lng], 17);
    setTimeout(() => currentMarker.openPopup(), 300);
  } catch {
    alert("地址定位失敗，請稍後再試");
  }
}

const VISIT_ALLOWED_DISTRICTS = {
  luzhu:    ["蘆竹區", "桃園區"],
  lzpaiwai: ["蘆竹區", "桃園區"],
  yangmei:  ["楊梅區", "觀音區"],
  ympaiwai: ["楊梅區", "觀音區"],
};
const MODE_NAMES = { luzhu: "蘆竹", lzpaiwai: "蘆竹排外", yangmei: "楊梅", ympaiwai: "楊梅排外" };
const TAOYUAN_DISTRICTS = ["桃園區", "中壢區", "平鎮區", "八德區", "楊梅區", "蘆竹區", "大溪區", "龜山區",
  "大園區", "觀音區", "新屋區", "龍潭區", "復興區"];

// 地點有寫區就只看地點，沒寫才看備註（備註常混著發文單位等其他區名）
function visitDistricts(label, note) {
  const find = s => TAOYUAN_DISTRICTS.filter(d => String(s || "").includes(d));
  const fromLabel = find(label);
  return fromLabel.length ? fromLabel : find(note);
}

// 回傳不屬於這個模式的區；空陣列＝沒問題或判斷不出來
function visitWrongDistricts(area, label, note) {
  const allowed = VISIT_ALLOWED_DISTRICTS[area];
  if (!allowed) return [];
  return visitDistricts(label, note).filter(d => !allowed.includes(d));
}

async function addVisit() {
  const label      = document.getElementById("visitLabel").value.trim();
  const visit_date = document.getElementById("visitDate").value;
  const visit_time = document.getElementById("visitTime").value;
  const note       = document.getElementById("visitNote").value.trim();
  const statusEl   = document.getElementById("visitStatus");

  if (!label || !visit_date) {
    statusEl.textContent = "❌ 請輸入地點與日期";
    statusEl.style.color = "#c00";
    return;
  }

  const wrong = visitWrongDistricts(mode, label, note);
  if (wrong.length) {
    const ok = confirm(`這筆會勘看起來在「${wrong.join("、")}」，\n` +
      `「${MODE_NAMES[mode]}」只放 ${VISIT_ALLOWED_DISTRICTS[mode].join("、")}。\n\n確定要放在「${MODE_NAMES[mode]}」嗎？`);
    if (!ok) {
      statusEl.textContent = "已取消，未新增";
      statusEl.style.color = "#c00";
      return;
    }
  }

  try {
    const res = await apiFetch(`${API}/visits/${mode}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label, visit_date, visit_time, note })
    });
    const result = await res.json();
    if (result.ok) {
      document.getElementById("visitLabel").value = "";
      document.getElementById("visitDate").value = "";
      document.getElementById("visitTime").value = "";
      document.getElementById("visitNote").value = "";
      statusEl.textContent = "✅ 已新增";
      statusEl.style.color = "#2F4F7F";
      await renderVisitList();
      checkVisitBanner(mode);
    } else {
      statusEl.textContent = `❌ ${result.error}`;
      statusEl.style.color = "#c00";
    }
  } catch (e) {
    statusEl.textContent = `❌ 網路錯誤：${e.message}`;
    statusEl.style.color = "#c00";
  }
}

// 截圖辨識：上傳公文截圖 → Vision OCR → 嘗試自動填入日期/時間/地點
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = () => resolve(reader.result.split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// 中文數字 → 阿拉伯數字（逐位讀法，用於民國年：一一五 → 115）
function cnDigitsToInt(s) {
  const map = { "零": 0, "〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9 };
  return Number([...s].map(c => map[c]).join(""));
}

// 中文數字 → 阿拉伯數字（一般讀法，用於月/日：六 → 6、十六 → 16、二十三 → 23）
function cnNumToInt(s) {
  const map = { "零": 0, "〇": 0, "一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10 };
  if (s.length === 1) return map[s];
  if (s === "十") return 10;
  if (s[0] === "十") return 10 + (map[s[1]] || 0);          // 十X
  if (s.length === 2) return map[s[0]] * 10;                 // X十
  if (s.length === 3) return map[s[0]] * 10 + map[s[2]];     // X十X
  return NaN;
}

// 從 OCR 文字嘗試解析日期/時間/地點
function parseOcrText(text) {
  const result = { date: null, time: null, label: null };

  const CN = "[一二三四五六七八九十〇零]";
  const dateRePat = `(\\d{2,3}|${CN}{2,3})\\s*年\\s*(\\d{1,2}|${CN}{1,3})\\s*月\\s*(\\d{1,2}|${CN}{1,3})\\s*日`;
  const dateRe = new RegExp(dateRePat);

  function parseMinguoMatch(m) {
    const toNum = (s, isYear) => /^\d+$/.test(s) ? Number(s) : (isYear ? cnDigitsToInt(s) : cnNumToInt(s));
    const y = toNum(m[1], true) + 1911;
    const mo = toNum(m[2], false);
    const d  = toNum(m[3], false);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31)
      return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    return null;
  }

  // 優先抓「會勘時間：」後面的日期與時間，避免誤取發文日期
  const visitTimeBlock = text.match(/會勘時間[:：]\s*([^\n]{0,60})/);
  if (visitTimeBlock) {
    const block = visitTimeBlock[1];
    const dm = block.match(new RegExp(dateRePat));
    if (dm) result.date = parseMinguoMatch(dm);
    const tm = block.match(/(上午|下午)\s*(\d{1,2})\s*時\s*(\d{1,2})?\s*分?/) ||
               block.match(/(\d{1,2}):(\d{2})/);
    if (tm) {
      if (tm[1] === "上午" || tm[1] === "下午") {
        let h = Number(tm[2]);
        if (tm[1] === "下午" && h < 12) h += 12;
        result.time = `${String(h).padStart(2, "0")}:${String(tm[3] || 0).padStart(2, "0")}`;
      } else {
        result.time = `${String(tm[1]).padStart(2, "0")}:${tm[2]}`;
      }
    }
  }

  // 日期未解析到，退而求其次用全文第一個日期
  if (!result.date) {
    const m = text.match(dateRe);
    if (m) result.date = parseMinguoMatch(m);
  }
  if (!result.date) {
    // 西元日期：2026/6/15、2026-06-15、2026.6.15
    const m = text.match(/(20\d{2})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})\s*日?/);
    if (m) result.date = `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
  }

  // 時間未從會勘時間區塊取到，退而求其次用全文第一個時間
  if (!result.time) {
    let m = text.match(/(\d{1,2}):(\d{2})/);
    if (m) {
      result.time = `${String(m[1]).padStart(2, "0")}:${m[2]}`;
    } else {
      m = text.match(/(上午|下午)\s*(\d{1,2})\s*時\s*(\d{1,2})?\s*分?/);
      if (m) {
        let h = Number(m[2]);
        if (m[1] === "下午" && h < 12) h += 12;
        result.time = `${String(h).padStart(2, "0")}:${String(m[3] || 0).padStart(2, "0")}`;
      }
    }
  }

  // 地點：抓「地點：」「會勘地點：」「地址：」後面的文字（到換行或全形/半形句點為止）
  m = text.match(/(?:會勘)?地點[:：]\s*([^\n]+)/) || text.match(/地址[:：]\s*([^\n]+)/);
  if (m) {
    result.label = m[1].trim();
  } else {
    // 沒有「地點/地址：」標籤時，嘗試直接找路名/路口（例：中興路/中興二街口）
    const road = /[一-鿿]{1,8}(?:路|街|大道)[一二三四五六七八九十百\d]*(?:段|巷|弄)?[一二三四五六七八九十百\d]*/;
    const re = new RegExp(`${road.source}(?:[\\/、與和]\\s*${road.source})?(?:口|交叉口)?`);
    m = text.match(re);
    if (m) result.label = m[0].trim();
  }

  return result;
}

// 移除「主持人/聯絡人/出席者/列席者/副本」等與會勘內容無關的內容
function stripIrrelevantLines(text) {
  // 會勘時間/地點已經解析進日期時間與地點欄位，留在備註只是重複；抄本/副本純屬公文流程
  const KEY = "(?:主持人|聯絡人|出席人|出席者|列席人|列席者|副本|抄本|會勘時間|會勘地點)";
  // 整行以該欄位開頭（含常見編號，如 一、二、(一)、1. 等）→ 整行移除
  const lineRe = new RegExp(`^[\\s　]*[（(]?[一二三四五六七八九十\\d]{0,3}[、.)）]?\\s*${KEY}`);
  let lines = text.split(/\r?\n/).filter(line => !lineRe.test(line.trim()));
  // 同一行中內嵌的欄位（例：「...　主持人：王科長」）→ 移除該段
  const inlineRe = new RegExp(`(?:^|[\\s　、,，])${KEY}[:：][^\\n　]*`, "g");
  lines = lines.map(line => line.replace(inlineRe, "").trim());
  // 只剩標籤沒有內容的行（例：「備註：」「列席者：」）也一併去掉，別白佔一行
  const emptyLabelRe = /^[^\s：:]{2,6}[：:]\s*$/;
  return lines.filter(l => l.length > 0 && !emptyLabelRe.test(l)).join("\n");
}

// 將解析結果（日期/時間/地點/全文）填入會勘表單
function applyOcrResult(text) {
  const parsed = parseOcrText(text);
  if (parsed.date)  document.getElementById("visitDate").value  = parsed.date;
  if (parsed.time)  document.getElementById("visitTime").value  = parsed.time;
  if (parsed.label) document.getElementById("visitLabel").value = parsed.label;
  document.getElementById("visitNote").value = stripIrrelevantLines(text);

  const statusEl = document.getElementById("visitOcrStatus");
  statusEl.style.display = "block";
  statusEl.style.color = "#2F4F7F";
  statusEl.textContent = "✅ 已解析貼上的文字，請檢查並修正欄位內容";
}

async function handleVisitOcr(file) {
  if (!file) return;
  const statusEl = document.getElementById("visitOcrStatus");
  statusEl.style.display = "block";
  statusEl.style.color = "#999";
  statusEl.textContent = "辨識中...";

  try {
    const base64 = await fileToBase64(file);
    const res = await apiFetch(`${API}/ocr`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: base64 })
    });
    const result = await res.json();
    if (result.error) throw new Error(result.error);

    const text = result.text || "";
    if (!text.trim()) {
      statusEl.style.color = "#c00";
      statusEl.textContent = "❌ 辨識不到文字，請手動輸入";
      return;
    }

    applyOcrResult(text);
    statusEl.style.color = "#2F4F7F";
    statusEl.textContent = "✅ 辨識完成，請檢查並修正欄位內容";
  } catch (e) {
    statusEl.style.color = "#c00";
    statusEl.textContent = `❌ 辨識失敗：${e.message}`;
  } finally {
    document.getElementById("visitOcrFile").value = "";
  }
}

async function deleteVisit(id) {
  if (!confirm("確定刪除此排程？")) return;
  await apiFetch(`${API}/visits/${mode}/${id}`, { method: "DELETE" });
  await renderVisitList();
  checkVisitBanner(mode);
}

// 將日期+時間轉成中文顯示，例：2026-06-15 + 16:00 → 6月15日（星期一）下午4時
function formatVisitDateTime(date, time) {
  const d = new Date(`${date}T00:00:00`);
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  let s = `${d.getMonth() + 1}月${d.getDate()}日（星期${weekdays[d.getDay()]}）`;
  if (time) {
    const [h, m] = time.split(":").map(Number);
    let h12 = h % 12;
    if (h12 === 0) h12 = 12;
    s += `${h < 12 ? "上午" : "下午"}${h12}時`;
    if (m) s += `${m}分`;
  }
  return s;
}

// ─────────────────────────────────────────
// 會勘提示橫幅：
//  - 今天的排程：只要還沒過會勘時間就提醒（沒填時間視為整天）
//  - 明天的排程：現在已過下午4點才提醒
// ─────────────────────────────────────────
async function checkVisitBanner(area) {
  const banner = document.getElementById("visitBanner");
  banner.style.display = "none";
  banner.innerHTML = "";
  if (!VISIT_MODES.includes(area)) return;

  try {
    const res  = await apiFetch(`${API}/visits/${area}`);
    const list = await res.json();

    const nowTime  = taiwanNowTime(); // HH:MM（台灣時區）
    const today    = todayStr(0);
    const tomorrow = todayStr(1);
    const dismissed = JSON.parse(localStorage.getItem("visitBannerDismissed") || "[]");

    const todayVisits = list.filter(v =>
      v.visit_date === today &&
      (!v.visit_time || v.visit_time >= nowTime) &&
      !dismissed.includes(`${v.id}_${v.visit_date}`)
    ).map(v => ({ ...v, _when: "今天" }));

    const tomorrowVisits = Number(nowTime.slice(0, 2)) >= 16
      ? list.filter(v => v.visit_date === tomorrow && !dismissed.includes(`${v.id}_${v.visit_date}`))
            .map(v => ({ ...v, _when: "明天" }))
      : [];

    const upcoming = [...todayVisits, ...tomorrowVisits];
    if (!upcoming.length) return;

    banner.innerHTML = upcoming.map(v => `
      <div style="display:flex;align-items:flex-start;gap:8px;background:#fff8e1;border:1.5px solid #ffd166;border-radius:10px;padding:10px 12px;margin-bottom:6px;box-shadow:0 2px 8px rgba(0,0,0,0.1);">
        <span style="font-size:18px">📅</span>
        <div style="flex:1;font-size:13px;color:#5a4a00;line-height:1.5">
          <b>${v._when}有會勘：${escapeHtml(v.label)}</b>　${escapeHtml(formatVisitDateTime(v.visit_date, v.visit_time))}
        </div>
        <button onclick="dismissVisitBanner(${v.id}, '${v.visit_date}')" style="border:none;background:transparent;font-size:16px;color:#999;cursor:pointer;line-height:1;padding:0">×</button>
      </div>
    `).join("");
    banner.style.display = "block";
  } catch {}
}

// 關閉提示只針對「該排程＋該日期」生效，換一天會重新提醒
function dismissVisitBanner(id, visitDate) {
  const key = `${id}_${visitDate}`;
  const today = todayStr(0);
  let dismissed = JSON.parse(localStorage.getItem("visitBannerDismissed") || "[]");
  // 順手清掉過期（早於今天）的紀錄，避免無限累積
  dismissed = dismissed.filter(k => {
    const d = k.split("_").slice(1).join("_");
    return d >= today;
  });
  if (!dismissed.includes(key)) dismissed.push(key);
  localStorage.setItem("visitBannerDismissed", JSON.stringify(dismissed));
  checkVisitBanner(mode);
}

// ─────────────────────────────────────────
// Web Push 推播訂閱
// ─────────────────────────────────────────
function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

async function updatePushButtonLabel() {
  const btn = document.getElementById("pushSubBtn");
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    btn.textContent = "🔔 此裝置不支援推播";
    btn.disabled = true;
    return;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    btn.textContent = sub ? "🔕 關閉會勘推播提醒" : "🔔 開啟會勘推播提醒";
  } catch {
    btn.textContent = "🔔 開啟會勘推播提醒";
  }
}

async function togglePushSubscription() {
  const statusEl = document.getElementById("visitStatus");
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    statusEl.textContent = "❌ 此裝置/瀏覽器不支援推播通知";
    statusEl.style.color = "#c00";
    return;
  }

  try {
    const reg = await navigator.serviceWorker.ready;
    const existing = await reg.pushManager.getSubscription();

    if (existing) {
      await apiFetch(`${API}/push/unsubscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: existing.endpoint })
      });
      await existing.unsubscribe();
      statusEl.textContent = "✅ 已關閉推播提醒";
      statusEl.style.color = "#2F4F7F";
    } else {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        statusEl.textContent = "❌ 未授權通知權限";
        statusEl.style.color = "#c00";
        return;
      }
      const { key } = await (await apiFetch(`${API}/push/vapid-public-key`)).json();
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(key)
      });
      await apiFetch(`${API}/push/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ area: mode, subscription: sub })
      });
      statusEl.textContent = "✅ 已開啟推播提醒（會勘前一天 16:00 後通知）";
      statusEl.style.color = "#2F4F7F";
    }
  } catch (e) {
    statusEl.textContent = `❌ 設定失敗：${e.message}`;
    statusEl.style.color = "#c00";
  }
  updatePushButtonLabel();
}


// ─────────────────────────────────────────
// 定位 + 最近路燈
// ─────────────────────────────────────────
// ─────────────────────────────────────────
// 批次加入清單
// ─────────────────────────────────────────
const BATCH_RANGE_MAX = 500;

// 0602515~0602520、0602515~20（後段只寫尾數）展開成連續編號，保留前導 0
function expandBatchIds(raw) {
  const text = String(raw).replace(/\s*[~～〜]\s*/g, "~");
  const out = [];
  for (const tok of text.split(/[\n,，、\s]+/).map(s => s.trim()).filter(Boolean)) {
    if (!tok.includes("~")) { out.push(tok); continue; }
    const m = tok.match(/^(.*?)(\d+)~(\D*)(\d+)$/);
    if (!m || (m[3] && m[3] !== m[1])) throw new Error(`看不懂的連續編號：${tok}（例：0602515~0602520）`);
    const [, prefix, a, , bRaw] = m;
    const b = bRaw.length < a.length ? a.slice(0, a.length - bRaw.length) + bRaw : bRaw;
    if (b.length !== a.length) throw new Error(`連續編號前後位數不同：${tok}`);
    const start = Number(a), end = Number(b);
    if (end < start) throw new Error(`連續編號後面比前面小：${tok}`);
    if (end - start + 1 > BATCH_RANGE_MAX) throw new Error(`連續編號一次最多 ${BATCH_RANGE_MAX} 筆：${tok}`);
    for (let n = start; n <= end; n++) out.push(prefix + String(n).padStart(a.length, "0"));
  }
  return [...new Set(out)];
}

async function doBatchAdd() {
  if (!TASK_MODES.includes(mode)) return;
  const status = document.getElementById("batchStatus");
  const raw    = document.getElementById("batchIds").value.trim();
  if (!raw) { status.textContent = "請輸入路燈編號"; return; }

  let ids;
  try { ids = expandBatchIds(raw); }
  catch (e) { status.textContent = `❌ ${e.message}`; return; }
  status.textContent = `送出 ${ids.length} 筆…`;

  const res    = await apiFetch(`${API}/tasks/${mode}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids })
  });
  const result = await res.json();

  let msg = `✅ 加入 ${result.added} 筆`;
  if (result.notFound?.length) msg += `，查無：${result.notFound.join("、")}`;
  if (result.ambiguous?.length) {
    // 台北市：燈牌號碼對到多筆不同路燈，不能自動選，列出來請使用者改用搜尋框逐一挑選
    msg += `\n⚠️ 以下號碼對到多筆不同路燈，未加入，請改用上方搜尋框查詢並選擇：${result.ambiguous.map(a => a.key).join("、")}`;
  }
  status.textContent = msg;

  await loadAndRenderTasks(mode);
  if (!result.notFound?.length && !result.ambiguous?.length) {
    document.getElementById("batchIds").value = "";
    document.getElementById("batchStatus").textContent = "";
    setTimeout(() => closeModal("batchModal"), 800);
  }
}

// ─────────────────────────────────────────
// TWD97 TM2 (EPSG:3826) → WGS84（前端版本）
// ─────────────────────────────────────────
function twd97ToWgs84(x, y) {
  const a=6378137,f=1/298.257222101,b=a*(1-f),e2=1-(b/a)**2,k0=0.9999,x0=250000,lon0=121*Math.PI/180;
  const xp=x-x0,M=y/k0;
  const mu=M/(a*(1-e2/4-3*e2**2/64-5*e2**3/256));
  const e1=(1-Math.sqrt(1-e2))/(1+Math.sqrt(1-e2));
  const phi1=mu+(3*e1/2-27*e1**3/32)*Math.sin(2*mu)+(21*e1**2/16-55*e1**4/32)*Math.sin(4*mu)+(151*e1**3/96)*Math.sin(6*mu)+(1097*e1**4/512)*Math.sin(8*mu);
  const sp=Math.sin(phi1),cp=Math.cos(phi1),tp=Math.tan(phi1);
  const N1=a/Math.sqrt(1-e2*sp**2),T1=tp**2,C1=e2*cp**2/(1-e2),R1=a*(1-e2)/(1-e2*sp**2)**1.5,D=xp/(N1*k0);
  const lat=phi1-(N1*tp/R1)*(D**2/2-(5+3*T1+10*C1-4*C1**2-9*e2)*D**4/24+(61+90*T1+298*C1+45*T1**2-252*e2-3*C1**2)*D**6/720);
  const lon=lon0+(D-(1+2*T1+C1)*D**3/6+(5-2*C1+28*T1-3*C1**2+8*e2+24*T1**2)*D**5/120)/cp;
  return { lat: lat*180/Math.PI, lng: lon*180/Math.PI };
}

// ─────────────────────────────────────────
// 台電圖號 → WGS84
// 格式：B0940CC25（9碼）或 Q0445DD4116（11碼）
// 先解碼成 TWD67 TM2，再 Molodensky → WGS84
// ─────────────────────────────────────────
const TAI_GRID = {
  'A':[170000,2750000],'B':[250000,2750000],'C':[330000,2750000],
  'D':[170000,2700000],'E':[250000,2700000],'F':[330000,2700000],
  'G':[170000,2650000],'H':[250000,2650000],'J':[90000,2600000],
  'K':[170000,2600000],'L':[250000,2600000],'M':[90000,2550000],
  'N':[170000,2550000],'O':[250000,2550000],'P':[90000,2500000],
  'Q':[170000,2500000],'R':[250000,2500000],'T':[170000,2450000],
  'U':[250000,2450000],'V':[170000,2400000],'W':[250000,2400000],
  'X':[275000,2614000],'Y':[275000,2564000]
};

function taipowerToWgs84(code) {
  code = code.trim().toUpperCase();
  const base = TAI_GRID[code[0]];
  if (!base) throw new Error("無效的台電圖號首字母：" + code[0]);
  if (code.length < 9) throw new Error("台電圖號長度不足（需至少9碼）");

  const t2x = parseInt(code.slice(1,3)) * 800;
  const t2y = parseInt(code.slice(3,5)) * 500;
  const t3x = (code.charCodeAt(5) - 65) * 100;
  const t3y = (code.charCodeAt(6) - 65) * 100;
  const t99x = code.length >= 11 ? (parseInt(code[9]) || 0) : 0;
  const t99y = code.length >= 11 ? (parseInt(code[10]) || 0) : 0;
  const t5x  = parseInt(code[7]) * 10 + t99x;
  const t5y  = parseInt(code[8]) * 10 + t99y;

  const tx = base[0] + t2x + t3x + t5x;
  const ty = base[1] + t2y + t3y + t5y;

  // TWD67 TM2 → TWD67 geodetic（Australian National Spheroid）
  const a=6378160.0, f=1/298.25, b=a*(1-f), e2=1-(b/a)**2;
  const k0=0.9999, x0=250000, lon0=121*Math.PI/180;
  const xp=tx-x0, M=ty/k0;
  const mu=M/(a*(1-e2/4-3*e2**2/64-5*e2**3/256));
  const e1=(1-Math.sqrt(1-e2))/(1+Math.sqrt(1-e2));
  const phi1=mu+(3*e1/2-27*e1**3/32)*Math.sin(2*mu)+(21*e1**2/16-55*e1**4/32)*Math.sin(4*mu)+(151*e1**3/96)*Math.sin(6*mu)+(1097*e1**4/512)*Math.sin(8*mu);
  const sp=Math.sin(phi1),cp=Math.cos(phi1),tp=Math.tan(phi1);
  const N1=a/Math.sqrt(1-e2*sp**2),T1=tp**2,C1=e2*cp**2/(1-e2),R1=a*(1-e2)/(1-e2*sp**2)**1.5,D=xp/(N1*k0);
  const lat67=phi1-(N1*tp/R1)*(D**2/2-(5+3*T1+10*C1-4*C1**2-9*e2)*D**4/24+(61+90*T1+298*C1+45*T1**2-252*e2-3*C1**2)*D**6/720);
  const lon67=lon0+(D-(1+2*T1+C1)*D**3/6+(5-2*C1+28*T1-3*C1**2+8*e2+24*T1**2)*D**5/120)/cp;

  // Molodensky：TWD67 → WGS84（towgs84=-752,-358,-179）
  const dX=-752, dY=-358, dZ=-179;
  const a2=6378137.0, f2=1/298.257223563, da=a2-a, df=f2-f;
  const sLa=Math.sin(lat67),cLa=Math.cos(lat67),sLo=Math.sin(lon67),cLo=Math.cos(lon67);
  const Nm=a/Math.sqrt(1-e2*sLa**2), Mm=a*(1-e2)/Math.pow(1-e2*sLa**2,1.5);
  const dLat=(-dX*sLa*cLo - dY*sLa*sLo + dZ*cLa + (a*df+f*da)*Math.sin(2*lat67))/Mm;
  const dLon=(-dX*sLo + dY*cLo)/(Nm*cLa);

  return { lat:(lat67+dLat)*180/Math.PI, lng:(lon67+dLon)*180/Math.PI };
}

// ─────────────────────────────────────────
// 自訂地點 Modal
// ─────────────────────────────────────────
let _coordTab = "wgs";

function switchCoordTab(tab) {
  _coordTab = tab;
  document.getElementById("coordWGS").style.display  = tab === "wgs" ? "block" : "none";
  document.getElementById("coordTAI").style.display  = tab === "tai" ? "block" : "none";
  document.getElementById("coordTabWGS").style.background = tab === "wgs" ? "#2F4F7F" : "#f0f0f0";
  document.getElementById("coordTabWGS").style.color      = tab === "wgs" ? "#fff"    : "#555";
  document.getElementById("coordTabTAI").style.background = tab === "tai" ? "#2F4F7F" : "#f0f0f0";
  document.getElementById("coordTabTAI").style.color      = tab === "tai" ? "#fff"    : "#555";
}

function openCustomModal(lat, lng) {
  if (!TASK_MODES.includes(mode)) return alert("請先進入蘆竹或楊梅模式");
  document.getElementById("customLabel").value   = "";
  document.getElementById("customLat").value     = lat != null ? Number(lat).toFixed(6) : "";
  document.getElementById("customLng").value     = lng != null ? Number(lng).toFixed(6) : "";
  document.getElementById("customTaiCode").value = "";
  document.getElementById("customStatus").textContent = "";
  // 有座標時預設停在經緯度頁
  switchCoordTab(lat != null ? "wgs" : "wgs");
  openModal("customModal");
}

// ─────────────────────────────────────────
// 智控器標籤可見性（縮放 >= 16 才顯示，避免 1000+ DOM 標籤拖慢縮放）
// ─────────────────────────────────────────
const CTRL_LABEL_MIN_ZOOM = 16;   // zoom 15 先顯示乾淨彩色點，16+ 再帶出編號標籤

// 啟用／關閉地圖旋轉（leaflet-rotate 的觸控與 shift 拖曳旋轉）
function setRotationEnabled(on) {
  const handlers = [map.touchRotate, map.shiftKeyRotate];
  for (const h of handlers) {
    if (!h) continue;
    on ? h.enable() : h.disable();
  }
  if (!on) {
    map.setBearing(0);   // 關閉時順手回正
    const btn = document.getElementById("northBtn");
    if (btn) btn.style.transform = "rotate(0deg)";
  }
  // 智控器隱藏指南針按鈕（不能轉就不需要）
  const northBtn = document.getElementById("northBtn");
  if (northBtn) northBtn.style.display = on ? "" : "none";
}

function updateCtrlLabelVisibility() {
  const mapEl = document.getElementById("map");
  if (!CTRL_MODES.includes(mode)) {
    mapEl.classList.remove("ctrl-labels-hidden");
    return;
  }
  mapEl.classList.toggle("ctrl-labels-hidden", map.getZoom() < CTRL_LABEL_MIN_ZOOM);
}

map.on("zoomend", updateCtrlLabelVisibility);

// 指南針圖示跟著地圖旋轉
map.on("rotate", () => {
  const bearing = map.getBearing();
  const btn = document.getElementById("northBtn");
  if (btn) btn.style.transform = `rotate(${-bearing}deg)`;
});

// 地圖長按（contextmenu 在手機上是長按）→ 自動帶入座標
map.on("contextmenu", (e) => {
  openCustomModal(e.latlng.lat, e.latlng.lng);
});

// 搜尋 marker 的 popup 關閉時自動移除 marker
map.on("popupclose", (e) => {
  if (currentMarker && !currentMarker._keep && e.popup === currentMarker.getPopup()) {
    map.removeLayer(currentMarker);
    currentMarker = null;
  }
});

async function doAddCustom() {
  if (!TASK_MODES.includes(mode)) return;
  const status = document.getElementById("customStatus");
  const label  = document.getElementById("customLabel").value.trim();
  if (!label) { status.textContent = "請輸入名稱"; return; }

  let lat = "", lng = "";

  if (_coordTab === "tai") {
    // 台電圖號 → WGS84
    const code = document.getElementById("customTaiCode").value.trim();
    if (!code) { status.textContent = "請輸入台電圖號"; return; }
    try {
      const wgs = taipowerToWgs84(code);
      lat = String(wgs.lat.toFixed(6));
      lng = String(wgs.lng.toFixed(6));
      status.textContent = `轉換完成：${lat}, ${lng}`;
    } catch (e) { status.textContent = "❌ " + e.message; return; }
  } else {
    lat = document.getElementById("customLat").value.trim();
    lng = document.getElementById("customLng").value.trim();
    if (!lat || !lng) status.textContent = "定位中…";
  }

  const res    = await apiFetch(`${API}/tasks/${mode}/custom`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label, lat, lng })
  });
  const result = await res.json();

  if (result.ok) {
    status.textContent = "✅ 已新增";
    await loadAndRenderTasks(mode);
    setTimeout(() => {
      closeModal("customModal");
      document.getElementById("customLabel").value = "";
      document.getElementById("customLat").value   = "";
      document.getElementById("customLng").value   = "";
      status.textContent = "";
    }, 800);
  } else {
    status.textContent = `❌ ${result.error}`;
  }
}

// ─────────────────────────────────────────
// 單筆編輯
// ─────────────────────────────────────────
let _editId = null;

function openEdit(id, address, lat, lng, watt, col) {
  _editId = id;
  document.getElementById("editId").textContent = `編號：${id}`;
  document.getElementById("editAddress").value = address || "";
  document.getElementById("editLat").value     = lat  ?? "";
  document.getElementById("editLng").value     = lng  ?? "";
  document.getElementById("editWatt").value    = watt ?? "";
  document.getElementById("editCol").value     = col  ?? "";
  document.getElementById("editStatus").textContent = "";
  openModal("editModal");
}

async function saveEdit() {
  if (!_editId) return;
  const status = document.getElementById("editStatus");
  status.textContent = "儲存中…";

  const body = {
    address: document.getElementById("editAddress").value.trim() || null,
    lat:     document.getElementById("editLat").value  !== "" ? document.getElementById("editLat").value  : null,
    lng:     document.getElementById("editLng").value  !== "" ? document.getElementById("editLng").value  : null,
    watt:    document.getElementById("editWatt").value !== "" ? Number(document.getElementById("editWatt").value) : null,
    col:     document.getElementById("editCol").value  !== "" ? Number(document.getElementById("editCol").value)  : null,
  };

  try {
    const res    = await apiFetch(`${API}/lamp/${encodeURIComponent(_editId)}?mode=${encodeURIComponent(mode)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await res.json();
    if (result.ok) {
      status.textContent = "✅ 儲存成功";
      setTimeout(() => closeModal("editModal"), 800);
    } else {
      status.textContent = `❌ ${result.error}`;
    }
  } catch (e) {
    status.textContent = `❌ ${e.message}`;
  }
}

// ─────────────────────────────────────────
// 管理員 / 匯入
// ─────────────────────────────────────────
function openImport() {
  if (LampAuth.user?.role !== "admin") return;
  openModal("importModal");
  loadXLSX().catch(() => {});   // 先在背景下載 Excel 元件，按「匯入」時通常已就緒
}

async function doImport() {
  const fileInput  = document.getElementById("importFile");
  const areasInput = document.getElementById("importAreas");
  const status     = document.getElementById("importStatus");
  const btn        = document.getElementById("importBtn");

  if (!fileInput.files.length) { status.textContent = "請選擇檔案"; return; }

  status.textContent = "解析中…";
  btn.disabled = true;

  try {
    await loadXLSX();
    const buf  = await fileInput.files[0].arrayBuffer();
    const wb   = XLSX.read(buf, { type: "array", raw: true });
    const ws   = wb.Sheets[wb.SheetNames[0]];
    const allRows = XLSX.utils.sheet_to_json(ws, { defval: null, raw: false });

    if (!allRows.length) throw new Error("檔案內無資料");

    // 只保留後端 COL_MAP 認識的欄位，丟掉其餘無用欄位
    const KNOWN_COLS = new Set([
      "路燈編號","開關箱編號","id",
      "地址","詳細位置","address",
      "緯度","lat","經度","lng",
      "燈泡瓦數","瓦特數","watt",
      "色溫","col",
      "X","Y",
      "區域","行政區"
    ]);
    const rows = allRows.map(r => {
      const slim = {};
      for (const k of Object.keys(r)) {
        if (KNOWN_COLS.has(k.trim())) slim[k] = r[k];
      }
      return slim;
    });

    // 解析行政區篩選（逗號或頓號分隔）
    const areasRaw = areasInput.value.trim();
    const areas = areasRaw
      ? areasRaw.split(/[,，、]/).map(a => a.trim()).filter(Boolean)
      : [];

    const BATCH = 2000;
    let done = 0;
    let allConflicts = [];
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH);
      const r = await apiFetch(`${API}/import`, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ data: chunk, areas })
      });
      const result = await r.json();
      if (!result.ok) throw new Error(result.error);
      done += chunk.length;
      if (Array.isArray(result.conflicts) && result.conflicts.length) {
        allConflicts = allConflicts.concat(result.conflicts);
      }
      const pct = Math.round(done / rows.length * 100);
      status.textContent = `上傳中… ${pct}%（${done} / ${rows.length} 筆）`;
    }

    if (allConflicts.length) {
      const sample = allConflicts.slice(0, 10).map(c => `${c.id}（原${c.existing_area}→匯入${c.incoming_area}）`).join("、");
      status.innerHTML = `✅ 匯入完成，但 ${allConflicts.length} 筆因為跟現有資料行政區不同（撞號）被跳過未覆蓋：<br>${sample}${allConflicts.length > 10 ? "…" : ""}`;
    } else {
      status.textContent = `✅ 匯入完成：${done} 筆`;
    }
    fileInput.value = "";
  } catch (e) {
    status.textContent = `❌ 錯誤：${e.message}`;
  } finally {
    btn.disabled = false;
  }
}

let locationMarker  = null;
let locationCircle  = null;
let locationHeading = 0;
let locationLatLng  = null;
let locationWatchId = null;          // 避免重複 watchPosition
let orientationAdded = false;        // 避免重複加 orientation listener
let lastOrientationTime = 0;         // 節流：最多 5 fps

// 任務 marker 色盤（null = 預設藍 L.Icon.Default；紅色保留給置頂）
// css 是色點顯示色；filter 是套在 Leaflet PNG 圖釘上的 CSS 濾鏡
const TASK_COLORS = [
  { hex: null,      css: "#2A81CB", filter: "" },                                                   // 預設藍
  { hex: "#38a169", css: "#38a169", filter: "hue-rotate(-63deg) saturate(0.9) brightness(1.05)" },  // 綠
  { hex: "#805ad5", css: "#805ad5", filter: "hue-rotate(56deg) saturate(1.3) brightness(1.05)" },   // 紫
  { hex: "#dd6b20", css: "#dd6b20", filter: "hue-rotate(179deg) saturate(2.4) brightness(1.1)" },   // 橘
];

const LEAFLET_PIN_URL    = "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png";
const LEAFLET_SHADOW_URL = "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png";

// 產生彩色版 Leaflet 圖釘（用 CSS filter 染色，保留原本形狀）
function getColorIcon(hex) {
  const entry  = TASK_COLORS.find(c => c.hex === hex);
  const filter = entry ? entry.filter : "";
  const fs     = filter ? `filter:${filter}` : "";
  return L.divIcon({
    html: `<div style="position:relative;width:25px;height:41px;overflow:visible">
      <img src="${LEAFLET_SHADOW_URL}" style="position:absolute;left:-1px;top:0;width:41px;height:41px;pointer-events:none">
      <img src="${LEAFLET_PIN_URL}" style="position:absolute;left:0;top:0;width:25px;height:41px;${fs}">
    </div>`,
    className:    "leaflet-div-icon-color",
    iconSize:     [25, 41],
    iconAnchor:   [12, 41],
    popupAnchor:  [1, -34],
    tooltipAnchor:[16, -28]
  });
}

// 優先任務 — 紅色圖釘（獨立 SVG，不在色盤中）
function getPriorityIcon() {
  return L.divIcon({
    html: `<div style="position:relative;width:25px;height:41px;overflow:visible">
      <img src="${LEAFLET_SHADOW_URL}" style="position:absolute;left:-1px;top:0;width:41px;height:41px;pointer-events:none">
      <img src="${LEAFLET_PIN_URL}" style="position:absolute;left:0;top:0;width:25px;height:41px;filter:hue-rotate(157deg) saturate(3) brightness(1.1)">
    </div>`,
    className:    "leaflet-div-icon-color",
    iconSize:     [25, 41],
    iconAnchor:   [12, 41],
    popupAnchor:  [1, -34],
    tooltipAnchor:[16, -28]
  });
}

// 任務卡片左側迷你圖釘（img + filter，與地圖一致）
function cardMarkerHtml(hex, isPriority) {
  if (isPriority && !hex) {
    // 置頂：紅色
    return `<img src="${LEAFLET_PIN_URL}" style="width:16px;height:26px;filter:hue-rotate(157deg) saturate(3) brightness(1.1)">`;
  }
  const entry  = TASK_COLORS.find(c => c.hex === hex);
  const filter = entry ? entry.filter : "";
  const fs     = filter ? `filter:${filter}` : "";
  return `<img src="${LEAFLET_PIN_URL}" style="width:16px;height:26px;${fs}">`;
}

// 產生方向 SVG 圖示
function makeLocationIcon(heading) {
  const svg = `
    <svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg">
      <g transform="rotate(${heading}, 20, 20)">
        <polygon points="20,4 26,20 20,17 14,20" fill="#4285F4" opacity="0.85"/>
      </g>
      <circle cx="20" cy="20" r="7" fill="#4285F4" stroke="white" stroke-width="2"/>
    </svg>`;
  return L.divIcon({
    html: svg,
    className: "",
    iconSize: [40, 40],
    iconAnchor: [20, 20]
  });
}

function updateLocationMarker() {
  if (!locationLatLng) return;
  if (locationMarker) locationMarker.setIcon(makeLocationIcon(locationHeading));
}

function resetNorth() {
  map.setBearing(0);
  document.getElementById("northBtn").style.transform = "rotate(0deg)";
}

async function locateUser() {
  if (!navigator.geolocation) return alert("此瀏覽器不支援定位功能");

  // iOS 13+ 羅盤權限（只申請一次）
  if (!orientationAdded && typeof DeviceOrientationEvent?.requestPermission === "function") {
    try {
      const perm = await DeviceOrientationEvent.requestPermission();
      if (perm !== "granted") alert("未取得方向感測器權限，方向功能無法使用");
    } catch {}
  }

  // 只加一次 orientation listener
  if (!orientationAdded) {
    window.addEventListener("deviceorientationabsolute", handleOrientation, true);
    window.addEventListener("deviceorientation",         handleOrientation, true);
    orientationAdded = true;
  }

  // 清掉舊的 watchPosition，避免重複
  if (locationWatchId !== null) {
    navigator.geolocation.clearWatch(locationWatchId);
    locationWatchId = null;
  }

  locationWatchId = navigator.geolocation.watchPosition(({ coords }) => {
    const { latitude: lat, longitude: lng, accuracy, heading } = coords;
    locationLatLng = [lat, lng];

    if (heading != null && !isNaN(heading)) locationHeading = heading;

    // 直接更新 circle，不刪掉重建
    if (locationCircle) {
      locationCircle.setLatLng([lat, lng]);
      locationCircle.setRadius(Math.min(accuracy, 200));
    } else {
      locationCircle = L.circle([lat, lng], {
        radius: Math.min(accuracy, 200),
        color: "#4285F4", fillColor: "#4285F4", fillOpacity: 0.08, weight: 1
      }).addTo(map);
    }

    if (!locationMarker) {
      locationMarker = L.marker([lat, lng], {
        icon: makeLocationIcon(locationHeading), zIndexOffset: 1000
      }).addTo(map).bindPopup("你在這裡");
      map.setView([lat, lng], 18);
    } else {
      locationMarker.setLatLng([lat, lng]);
      updateLocationMarker();
    }

  }, () => alert("無法取得定位資訊"),
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
}

function handleOrientation(e) {
  // 節流：最多每 200ms 更新一次（避免每秒幾十次重繪 SVG）
  const now = Date.now();
  if (now - lastOrientationTime < 200) return;
  lastOrientationTime = now;

  let heading = null;
  if (e.webkitCompassHeading != null) {
    heading = e.webkitCompassHeading;
  } else if (e.absolute && e.alpha != null) {
    heading = 360 - e.alpha;
  } else if (e.alpha != null) {
    heading = 360 - e.alpha;
  }
  if (heading != null) {
    locationHeading = heading;
    updateLocationMarker();
  }
}

function taskAttribution(task) {
  const time = task.added_ms ? new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(task.added_ms)).reduce((o, p) => ({ ...o, [p.type]: p.value }), {}) : null;
  return [task.added_by, time ? `${time.month}/${time.day} ${time.hour}:${time.minute}` : ""].filter(Boolean).join(" · ");
}

window.addEventListener("lamp-authenticated", () => {
  map.invalidateSize();
  handleRoute();
});
window.addEventListener("lamp-locked", () => {
  for (const area of Object.keys(taskCache)) taskCache[area] = [];
  visitListCache = [];
  ctrlClusterCache = {};
  if (clusterGroup) { map.removeLayer(clusterGroup); clusterGroup = null; }
  favMarkers.forEach(marker => map.removeLayer(marker));
  favMarkers = [];
  customMarkers.forEach(marker => map.removeLayer(marker));
  customMarkers = [];
  if (currentMarker) { map.removeLayer(currentMarker); currentMarker = null; }
  clearNearby();
  map.closePopup();
  closeTaskPanel();
  document.getElementById("taskCards").replaceChildren();
  document.getElementById("visitList").replaceChildren();
  document.getElementById("usersList").replaceChildren();
});
