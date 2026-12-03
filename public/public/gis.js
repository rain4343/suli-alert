/* gis.js - Spatial layer: IDW rainfall surface, nearest school, flood-zone polygons */
const GIS = (() => {
  const RAMP = [[0, [34, 197, 94, 0]], [15, [234, 179, 8, 150]], [35, [239, 68, 68, 190]], [60, [127, 29, 29, 220]]];
  const PAD = 0.05, GRID = 120, POWER = 2;
  let map = null, rainLayer = null, getSchools = () => [];

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Haversine distance in km
  function dist(lat1, lng1, lat2, lng2) {
    const R = 6371, t = Math.PI / 180;
    const a = Math.sin((lat2 - lat1) * t / 2) ** 2 +
      Math.cos(lat1 * t) * Math.cos(lat2 * t) * Math.sin((lng2 - lng1) * t / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  // Inverse Distance Weighting over known points {lat, lng, v}
  function idw(pts, lat, lng) {
    let num = 0, den = 0;
    for (const p of pts) {
      const d = dist(lat, lng, p.lat, p.lng);
      if (d < 0.01) return p.v;
      const w = 1 / d ** POWER;
      num += w * p.v; den += w;
    }
    return den ? num / den : 0;
  }

  function colorFor(v) {
    for (let i = 1; i < RAMP.length; i++) {
      if (v <= RAMP[i][0]) {
        const [v0, c0] = RAMP[i - 1], [v1, c1] = RAMP[i];
        const t = (v - v0) / (v1 - v0);
        return c0.map((c, k) => Math.round(c + (c1[k] - c) * t));
      }
    }
    return RAMP[RAMP.length - 1][1];
  }

  function bounds(schools) {
    const lats = schools.map((s) => s.lat), lngs = schools.map((s) => s.lng);
    return [[Math.min(...lats) - PAD, Math.min(...lngs) - PAD], [Math.max(...lats) + PAD, Math.max(...lngs) + PAD]];
  }

  function rasterDataURL(pts, b) {
    const [[s, w], [n, e]] = b;
    const c = document.createElement('canvas');
    c.width = c.height = GRID;
    const ctx = c.getContext('2d'), img = ctx.createImageData(GRID, GRID);
    for (let y = 0; y < GRID; y++) {
      const lat = n - (y + 0.5) * (n - s) / GRID;
      for (let x = 0; x < GRID; x++) {
        const lng = w + (x + 0.5) * (e - w) / GRID;
        const [r, g, bl, a] = colorFor(idw(pts, lat, lng));
        const i = (y * GRID + x) * 4;
        img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = bl; img.data[i + 3] = a;
      }
    }
    ctx.putImageData(img, 0, 0);
    return c.toDataURL();
  }

  function drawRain(analyzed) {
    if (!map || !analyzed.length) return;
    const pts = analyzed.map((s) => ({ lat: s.lat, lng: s.lng, v: s.r24 }));
    const b = bounds(analyzed);
    if (rainLayer) map.removeLayer(rainLayer);
    rainLayer = L.imageOverlay(rasterDataURL(pts, b), b, { opacity: 0.6, interactive: false }).addTo(map);
  }

  function nearest(lat, lng, schools) {
    let best = null;
    for (const s of schools) {
      const d = dist(lat, lng, s.lat, s.lng);
      if (!best || d < best.d) best = { s, d };
    }
    return best;
  }

  function onClick(e) {
    const list = getSchools();
    if (!list.length) return;
    const { lat, lng } = e.latlng;
    const pts = list.map((s) => ({ lat: s.lat, lng: s.lng, v: s.r24 }));
    const n = nearest(lat, lng, list);
    const rain = idw(pts, lat, lng);
    L.popup().setLatLng(e.latlng).setContent(
      `<div dir="rtl" style="font-family:KJino,Tahoma,sans-serif">
        <b>نزیکترین قوتابخانە:</b> ${esc(n.s.name)}<br>
        <b>دووری:</b> ${n.d.toFixed(2)} km<br>
        <b>بارانی ٢٤ کاتژمێر (IDW):</b> ${rain.toFixed(1)} mm</div>`
    ).openOn(map);
  }

  // Point-in-polygon (ray casting). GeoJSON coords are [lng, lat].
  function inRing(lat, lng, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > lat) !== (yj > lat) && lng < (xj - xi) * (lat - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function inPolygon(lat, lng, geom) {
    if (!geom) return false;
    const polys = geom.type === 'Polygon' ? [geom.coordinates]
      : geom.type === 'MultiPolygon' ? geom.coordinates : [];
    return polys.some((rings) => inRing(lat, lng, rings[0]) &&
      !rings.slice(1).some((hole) => inRing(lat, lng, hole)));
  }

  // Marks schools inside flood polygons as flood_prone and draws the zones
  async function applyFloodZones(schools, url) {
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const gj = await res.json();
      for (const s of schools) {
        if (gj.features.some((f) => inPolygon(s.lat, s.lng, f.geometry))) s.flood_prone = true;
      }
      if (gj.features.length) {
        L.geoJSON(gj, { style: { color: '#3b82f6', weight: 1, fillOpacity: 0.25 } }).addTo(map);
      }
    } catch (err) {
      console.warn('Flood zones not loaded:', err);
    }
  }

  // Current hour in Iraq time, as "YYYY-MM-DDTHH" to match Open-Meteo local timestamps
  function nowKey() {
    return new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Baghdad' }).replace(' ', 'T').slice(0, 13);
  }

  function init(m, getter) {
    map = m;
    getSchools = getter;
    map.on('click', onClick);
  }

  return { init, drawRain, applyFloodZones, nowKey };
})();
