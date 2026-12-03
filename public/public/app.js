/* ==========================================================
   suli-alert - app.js
   ========================================================== */

// ---------- Config ----------
const CONFIG = {
  TTL: 30 * 60 * 1000,
  MAX_STALE: 6 * 60 * 60 * 1000,
  CACHE_KEY: 'school_wx_cache_v2', // offline copy of the last API response only
  API: { schools: '/api/schools', zones: '/api/flood-zones', weather: '/api/weather', alerts: '/api/alerts' },
  THRESH: { warning: 15, dangerDefault: 35, dangerFloodProne: 20 },
  CENTER: [35.53, 45.42],
};

const RISK = {
  safe:    { label: 'سەلامەت',      pin: 'pin-safe',    text: 'text-green-400',  badge: 'bg-green-500/20 text-green-300' },
  warning: { label: 'ئاگاداربوون',  pin: 'pin-warning', text: 'text-yellow-400', badge: 'bg-yellow-500/20 text-yellow-300' },
  danger:  { label: 'مەترسی لافاو', pin: 'pin-danger',  text: 'text-red-400',    badge: 'bg-red-500/20 text-red-300' },
};

// ---------- State ----------
const state = {
  schools: [],
  analyzed: [],
  byId: {},
  filter: 'all',
  query: '',
  map: null,
  cluster: null,
  chart: null,
  fitted: false,
  lastAlert: {},
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sum = (arr) => arr.reduce((a, b) => a + (Number(b) || 0), 0);

// ---------- API helpers ----------
async function api(url, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (!res.ok) throw new Error(`${url} HTTP ${res.status}`);
    return await res.json();
  } finally { clearTimeout(timer); }
}

// Saves an alert or report to the database. Never blocks the user action.
function logAlert(entry) {
  fetch(CONFIG.API.alerts, {
    method: 'POST', keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  }).then((res) => {
    if (res.ok && entry.school_id) {
      state.lastAlert[entry.school_id] = { channel: entry.channel, created_at: new Date().toISOString() };
    }
  }).catch((err) => console.warn('Alert log failed:', err));
}

async function loadLastAlerts() {
  try {
    const rows = await api(`${CONFIG.API.alerts}/latest`);
    state.lastAlert = Object.fromEntries(rows.map((r) => [r.school_id, r]));
  } catch (err) { console.warn('Alert history not loaded:', err); }
}

// ---------- Weather: served from the database by the API ----------
function readCache() {
  try { return JSON.parse(localStorage.getItem(CONFIG.CACHE_KEY) || 'null'); } catch { return null; }
}

async function fetchWeather(force = false) {
  try {
    const payload = await api(`${CONFIG.API.weather}${force ? '?refresh=1' : ''}`);
    try { localStorage.setItem(CONFIG.CACHE_KEY, JSON.stringify({ t: payload.t, data: payload.data })); } catch { /* storage blocked */ }
    return payload;
  } catch (err) {
    console.error('Weather fetch failed:', err);
    // Offline: fall back to the last API response only while it is recent enough to be trusted
    const cached = readCache();
    if (cached && Date.now() - cached.t <= CONFIG.MAX_STALE) return { t: cached.t, data: cached.data, stale: true };
    throw err;
  }
}

// ---------- Risk engine ----------
function analyze(school, hourly) {
  const times = hourly.time.slice(0, 48);
  const prec = hourly.precipitation.slice(0, 48).map((v) => Number(v) || 0);
  const rain = hourly.rain.slice(0, 48).map((v) => Number(v) || 0);

  const start = Math.max(0, times.findIndex((t) => t.slice(0, 13) >= GIS.nowKey()));
  const r24 = sum(prec.slice(start, start + 24));
  const threshold = school.flood_prone ? CONFIG.THRESH.dangerFloodProne : CONFIG.THRESH.dangerDefault;

  let level = 'safe';
  if (r24 > threshold) level = 'danger';
  else if (r24 >= CONFIG.THRESH.warning) level = 'warning';

  const win = prec.slice(start, start + 24);
  const peakIdx = start + win.indexOf(Math.max(...win));
  return {
    ...school, level, r24, prec, rain, times,
    peak: { t: times[peakIdx].replace('T', ' '), v: prec[peakIdx] },
  };
}

// ---------- Map ----------
function initMap() {
  state.map = L.map('map').setView(CONFIG.CENTER, 10);
  let fellBack = false;
  const dark = L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=cb1_5k8r_1_e773f370f21a929a2806132a', {
    attribution: '&copy; OpenStreetMap &copy; CARTO', subdomains: 'abcd', maxZoom: 19,
  });
  dark.on('tileerror', () => {
    if (fellBack) return;
    fellBack = true;
    state.map.removeLayer(dark);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(state.map);
  });
  dark.addTo(state.map);
  state.cluster = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45 }).addTo(state.map);
}

function drawMarkers(list) {
  state.cluster.clearLayers();
  list.forEach((s) => {
    const icon = L.divIcon({
      className: '',
      html: `<div class="pin ${RISK[s.level].pin}"></div>`,
      iconSize: [18, 18], iconAnchor: [9, 9],
    });
    const marker = L.marker([s.lat, s.lng], { icon, title: s.name })
      .bindTooltip(`${esc(s.name)} · ${s.r24.toFixed(1)} mm`, { direction: 'top' })
      .on('click', () => openModal(s.id));
    state.cluster.addLayer(marker);
    s._marker = marker;
  });
  if (!state.fitted && list.length) {
    state.map.fitBounds(L.latLngBounds(list.map((s) => [s.lat, s.lng])).pad(0.2));
    state.fitted = true;
  }
}

// ---------- List & KPIs ----------
function renderList(list) {
  $('list').innerHTML = list.length
    ? list.map((s) => `
        <button data-id="${esc(s.id)}" class="w-full text-right p-3 rounded-lg bg-slate-800/60 hover:bg-slate-800 flex justify-between items-center gap-2">
          <span class="truncate">${esc(s.name)}</span>
          <span class="text-xs whitespace-nowrap ${RISK[s.level].text}">${s.r24.toFixed(1)} mm · ${RISK[s.level].label}</span>
        </button>`).join('')
    : '<p class="text-slate-400 text-sm p-3">هیچ قوتابخانەیەک نەدۆزرایەوە</p>';
}

function renderKPIs() {
  const has = state.analyzed.length > 0;
  const count = (lvl) => (has ? state.analyzed.filter((s) => s.level === lvl).length : '—');
  $('k-total').textContent = has ? state.analyzed.length : '—';
  $('k-safe').textContent = count('safe');
  $('k-warning').textContent = count('warning');
  $('k-danger').textContent = count('danger');
}

function applyFilters() {
  const q = state.query.trim().toLowerCase();
  const list = state.analyzed
    .filter((s) => state.filter === 'all' || s.level === state.filter)
    .filter((s) => !q || s.name.toLowerCase().includes(q))
    .sort((a, b) => ['danger', 'warning', 'safe'].indexOf(a.level) - ['danger', 'warning', 'safe'].indexOf(b.level));
  renderList(list);
  drawMarkers(list);
}

// ---------- Modal ----------
function alertText(s) {
  const head = s.level === 'danger' ? '⚠️ مەترسی لافاو' : 'ئاگادارکردنەوە';
  return `${head}\nقوتابخانە: ${s.name}\nبارانبارین لە 24 کاتژمێری داهاتوودا: ${s.r24.toFixed(1)} mm\nکاتی لوتکە: ${s.peak.t} (${s.peak.v.toFixed(1)} mm)\nئاستی مەترسی: ${RISK[s.level].label}\nتکایە ئاگاداری بن و ڕێنماییەکانی فریاکەوتن جێبەجێ بکەن.`;
}

function lastAlertLine(id) {
  const a = state.lastAlert[id];
  if (!a) return 'هێشتا هیچ ئاگادارکردنەوەیەک نەنێردراوە';
  const via = a.channel === 'whatsapp' ? 'واتسئاپ' : 'تێلیگرام';
  return `دوایین ئاگادارکردنەوە: ${new Date(a.created_at).toLocaleString()} · ${via}`;
}

function openModal(id) {
  const s = state.byId[id];
  if (!s) return;
  const r = RISK[s.level];
  const message = alertText(s);
  const text = encodeURIComponent(message);
  const wa = `https://wa.me/${s.manager_phone.replace(/\D/g, '')}?text=${text}`;
  const tg = `https://t.me/share/url?text=${text}`;

  $('m-body').innerHTML = `
    <div class="flex justify-between items-start gap-3 mb-3">
      <div>
        <h2 class="text-lg font-bold">${esc(s.name)}</h2>
        <p class="text-xs text-slate-400">${s.lat.toFixed(4)}, ${s.lng.toFixed(4)}${s.flood_prone ? ' · ناوچەی لافاوخێز' : ''}</p>
      </div>
      <span class="px-2 py-1 rounded text-xs font-bold ${r.badge}">${r.label}</span>
    </div>
    <div class="grid grid-cols-3 gap-2 text-center mb-3">
      <div class="bg-slate-800 rounded-lg p-2"><p class="text-xs text-slate-400">بارانی 24 کاتژمێر</p><p class="font-bold">${s.r24.toFixed(1)} mm</p></div>
      <div class="bg-slate-800 rounded-lg p-2"><p class="text-xs text-slate-400">کاتی لوتکە</p><p class="font-bold text-xs">${esc(s.peak.t)}</p></div>
      <div class="bg-slate-800 rounded-lg p-2"><p class="text-xs text-slate-400">بەرزترین بارین</p><p class="font-bold">${s.peak.v.toFixed(1)} mm</p></div>
    </div>
    <div class="h-64 mb-4"><canvas id="chart"></canvas></div>
    <div class="grid sm:grid-cols-2 gap-2">
      <a href="${wa}" data-channel="whatsapp" target="_blank" rel="noopener" class="text-center px-4 py-2.5 rounded-lg bg-green-600 hover:bg-green-500 font-semibold">ناردنی ئاگادارکردنەوە · واتسئاپ</a>
      <a href="${tg}" data-channel="telegram" target="_blank" rel="noopener" class="text-center px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 font-semibold">ناردن بە تێلیگرام</a>
    </div>
    <p class="text-xs text-slate-500 mt-3">ژمارەی بەڕێوەبەر: <span dir="ltr">${esc(s.manager_phone)}</span></p>
    <p id="m-last" class="text-xs text-slate-500 mt-1">${esc(lastAlertLine(s.id))}</p>`;

  $('m-body').querySelectorAll('[data-channel]').forEach((a) => a.addEventListener('click', () => {
    logAlert({
      school_id: s.id, channel: a.dataset.channel, level: s.level,
      rain_24h: s.r24, peak_time: s.peak.t, peak_mm: s.peak.v, message,
    });
    $('m-last').textContent = 'ئاگادارکردنەوە تۆمار کرا';
  }));

  $('modal').classList.remove('hidden');
  drawChart(s);
}

function drawChart(s) {
  if (state.chart) state.chart.destroy();
  state.chart = new Chart($('chart'), {
    type: 'bar',
    data: {
      labels: s.times.map((t) => t.slice(5, 16).replace('T', ' ')),
      datasets: [
        { label: 'بارانبارین (mm)', data: s.prec, backgroundColor: '#38bdf8', borderRadius: 3 },
        { type: 'line', label: 'باران (mm)', data: s.rain, borderColor: '#f97316', pointRadius: 0, tension: 0.3 },
      ],
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { labels: { color: '#cbd5e1' } } },
      scales: {
        x: { ticks: { color: '#94a3b8', maxTicksLimit: 10, maxRotation: 0 }, grid: { display: false } },
        y: { ticks: { color: '#94a3b8' }, grid: { color: '#1e293b' }, beginAtZero: true },
      },
    },
  });
}

function closeModal() {
  $('modal').classList.add('hidden');
  if (state.chart) { state.chart.destroy(); state.chart = null; }
}

// ---------- Report ----------
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 2500);
}

async function copyReport() {
  const list = state.analyzed
    .filter((s) => s.level !== 'safe')
    .sort((a, b) => (a.level === 'danger' ? -1 : 1) - (b.level === 'danger' ? -1 : 1));
  const stamp = new Date().toLocaleString();
  const body = list.length
    ? list.map((s, i) => `${i + 1}. ${s.name} — ${RISK[s.level].label} — ${s.r24.toFixed(1)} mm`).join('\n')
    : 'هیچ قوتابخانەیەک لە مەترسیدا نییە.';
  const text = `ڕاپۆرتی مەترسی (${stamp})\nکۆی مەترسیدار: ${list.length} قوتابخانە\n${body}`;
  try {
    await navigator.clipboard.writeText(text);
    logAlert({ channel: 'report', message: text });
    toast('ڕاپۆرت کۆپی کرا');
  } catch {
    toast('کۆپیکردن شکستی هێنا');
  }
}

// ---------- Load / refresh ----------
async function load(force = false) {
  const step = (name, fn) => { try { return fn(); } catch (err) { console.error(name, err); return null; } };
  $('status').textContent = 'لە حاڵی بارکردندا...';

  try {
    if (!state.schools.length) {
      const schools = await api(CONFIG.API.schools);
      if (!schools.length) throw new Error('No schools in the database');
      state.schools = schools;
      await GIS.applyFloodZones(state.schools, CONFIG.API.zones);
      loadLastAlerts();
    }
  } catch (err) {
    console.error(err);
    $('status').textContent = 'لیستی قوتابخانەکان لە بنکەدراوە بار نەبوو.';
    return;
  }

  let cache;
  try {
    cache = await fetchWeather(force);
  } catch (err) {
    // No live data and no recent cache: say so, and do not show any risk level
    state.analyzed = []; state.byId = {};
    renderKPIs(); applyFilters();
    document.documentElement.dataset.level = 'warning';
    $('hero-title').textContent = 'داتای کەشوهەوا بەردەست نییە';
    $('updated').textContent = '';
    $('status').textContent = 'پەیوەندی بە سەرچاوەی کەشوهەوا نەبوو و داتای کۆنی تازە نییە. پەڕەکە دووبارە بکەرەوە.';
    return;
  }

  // Schools without a forecast are excluded and counted, never guessed
  const ok = state.schools.filter((s) => cache.data[s.id]);
  state.analyzed = ok.map((s) => analyze(s, cache.data[s.id]));
  state.byId = Object.fromEntries(state.analyzed.map((s) => [s.id, s]));
  renderKPIs();
  applyFilters();
  state.map.invalidateSize();
  step('rain', () => GIS.drawRain(state.analyzed));
  step('charts', () => Dash.render(state.analyzed));

  // Atmosphere and headline follow the worst current condition
  const d = state.analyzed.filter((s) => s.level === 'danger').length;
  const w = state.analyzed.filter((s) => s.level === 'warning').length;
  document.documentElement.dataset.level = d ? 'danger' : w ? 'warning' : 'safe';
  $('hero-title').textContent = d ? `${d} قوتابخانە لە مەترسی لافاودان`
    : w ? `${w} قوتابخانە ئامادەباشی دەوێت`
    : 'هەموو قوتابخانەکان سەلامەتن';

  const ageMin = Math.round((Date.now() - cache.t) / 60000);
  $('updated').textContent = `${cache.stale ? 'داتای کۆن · ' : ''}نوێکراوە: ${new Date(cache.t).toLocaleTimeString()}`;
  const missing = state.schools.length - ok.length;
  $('status').textContent = [
    cache.stale ? `داتا ${ageMin} خولەک کۆنە` : '',
    missing ? `${missing} قوتابخانە داتای نییە` : '',
    `${ok.length} قوتابخانە لەسەر نەخشە`,
  ].filter(Boolean).join(' · ');
}

// ---------- Wiring ----------
function wireEvents() {
  $('list').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-id]');
    if (!btn) return;
    const s = state.byId[btn.dataset.id];
    state.map.setView([s.lat, s.lng], 14);
    openModal(s.id);
  });
  $('search').addEventListener('input', (e) => { state.query = e.target.value; applyFilters(); });
  $('filters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-f]');
    if (!btn) return;
    state.filter = btn.dataset.f;
    document.querySelectorAll('#filters [data-f]').forEach((b) => b.classList.toggle('active', b === btn));
    applyFilters();
  });
  $('refresh').addEventListener('click', () => load(true));
  $('copy').addEventListener('click', copyReport);
  $('close').addEventListener('click', closeModal);
  $('modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });
}

function registerSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch((err) => console.warn('SW failed', err));
  }
}

document.addEventListener('DOMContentLoaded', () => {
  if (typeof L === 'undefined') { $('status').textContent = 'کتێبخانەی نەخشە بار نەبوو. پەیوەندی ئینتەرنێت بپشکنە.'; return; }
  initMap();
  GIS.init(state.map, () => state.analyzed);
  wireEvents();
  registerSW();
  load();
  setInterval(() => load(), CONFIG.TTL);
});
