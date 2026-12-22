import { SUPABASE_URL, SUPABASE_KEY, MAP_STYLE, DEFAULT_CENTER } from './config.js';
import { isOpenNow, todayText, weekText } from './hours.js';

const maplibregl = window.maplibregl;
const tg = window.Telegram?.WebApp;
const inTelegram = !!tg?.initData;

// ---------- Turlar ----------
const CATS = [
  ['oziq-ovqat', '🛒', 'Oziq-ovqat', '#16a34a'],
  ['non-shirinlik', '🥖', 'Non va shirinlik', '#d97706'],
  ['dorixona', '💊', 'Dorixona', '#0d9488'],
  ['gosht-sut', '🥩', "Go'sht va sut", '#dc2626'],
  ['meva-sabzavot', '🍎', 'Meva-sabzavot', '#65a30d'],
  ['bozor', '🧺', 'Bozor', '#92400e'],
  ['kiyim', '👕', 'Kiyim', '#9333ea'],
  ['elektronika', '📱', 'Elektronika', '#2563eb'],
  ['uy-qurilish', '🔨', 'Uy va qurilish', '#ea580c'],
  ['gozallik', '💄', "Go'zallik", '#db2777'],
  ['avto', '🚗', 'Avto', '#475569'],
  ['boshqa', '🏪', 'Boshqa', '#6b7280'],
];
const CAT = Object.fromEntries(CATS.map(([id, icon, label, color]) => [id, { id, icon, label, color }]));

// Nomsiz do'konlar uchun OSM turi tarjimasi
const SHOP_UZ = {
  convenience: "Oziq-ovqat do'koni", supermarket: 'Supermarket', grocery: "Oziq-ovqat do'koni",
  general: "Universal do'kon", department_store: 'Univermag', kiosk: 'Kiosk', wholesale: 'Ulgurji savdo',
  bakery: 'Novvoyxona', pastry: 'Qandolatchilik', confectionery: 'Shirinliklar',
  butcher: 'Qassob', dairy: 'Sut mahsulotlari', greengrocer: 'Meva-sabzavot',
  pharmacy: 'Dorixona', chemist: 'Maishiy kimyo', marketplace: 'Bozor',
  clothes: 'Kiyim-kechak', shoes: 'Poyabzal', mobile_phone: 'Telefonlar', electronics: 'Elektronika',
  computer: 'Kompyuterlar', appliance: 'Maishiy texnika', hardware: "Xo'jalik mollari",
  building_materials: 'Qurilish mollari', furniture: 'Mebel', beauty: "Go'zallik saloni",
  cosmetics: 'Kosmetika', hairdresser: 'Sartaroshxona', car_parts: 'Avto ehtiyot qismlar',
  car_repair: 'Avtoservis', car: 'Avtosalon', tyres: 'Shinalar', alcohol: 'Ichimliklar',
  beverages: 'Ichimliklar', florist: 'Gullar', books: 'Kitoblar', stationery: 'Kanselyariya',
  gift: "Sovg'alar", toys: "O'yinchoqlar", optician: 'Optika', jewelry: 'Zargarlik', mall: 'Savdo markazi',
  copyshop: "Nusxa ko'chirish", laundry: 'Kir yuvish', dry_cleaning: 'Kimyoviy tozalash', pet: 'Uy hayvonlari',
  sports: 'Sport mollari', variety_store: "Arzon do'kon", second_hand: "Ikkinchi qo'l",
};

// ---------- Holat ----------
const state = { cats: new Set(), openOnly: false, shops: [], selectedId: null, picking: false };

// ---------- Yordamchilar ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), ms);
}

async function rpc(fn, args) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch {}
  if (!r.ok) throw new Error(data?.message || `Xato ${r.status}`);
  return data;
}

const shopKind = (s) => SHOP_UZ[s.osm_shop] || CAT[s.category]?.label || "Do'kon";
// OSM'da nom o'rniga tur yozilgan bo'lsa ("Магазин", "Dorixona", "Шиномонтаж") - nomsiz deb hisoblaymiz
const GENERIC_NAME = /^(магазин|магазин продуктов|продуктовый магазин|продуктовый|продукты|минимаркет|мини[ -]?маркет|mini[ -]?market|market|маркет|супермаркет|supermarket|универсам|гастроном|киоск|kiosk|shop|дукон|дала дукон|do'?kon|озик[ -]?овкат|oziq[ -]?ovqat( do'?koni)?|аптека|dorixona|pharmacy|apteka|автосервис|вулканизация|шиномонтаж|замена масла|автозапчасти|автомастерская|сто|парикмахерская|хозмаг|хозтовары|химчистка|базарчик|вино[ -]водка|non|хлеб|лепешки|лепёшки|иссик нон|самса|стройматериалы|зоомагазин|мебель|салон красоты|ателье( мод)?|канцтовары|цветы|овощи( и)?( фрукты)?|фрукты|мясо|мясной|сигареты|сиги|табак)$/;
const normName = (n) => String(n).replace(/["«»`]/g, '').replace(/[ʻ’‘]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
const realName = (s) => (s.name && !GENERIC_NAME.test(normName(s.name)) ? s.name : null);
const shopTitle = (s) => realName(s) || shopKind(s);

// Foydalanuvchi belgisi (3 soat) ish vaqtidan ustun
function statusOf(s) {
  if (s.owner_status !== null && s.owner_status !== undefined) return { open: s.owner_status, by: 'owner' };
  if (s.reported_open !== null && s.reported_open !== undefined) return { open: s.reported_open, by: 'report' };
  const o = isOpenNow(s.opening_hours);
  return { open: o, by: o === null ? null : 'hours' };
}

const distText = (m) => m == null ? '' : m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;

function minutesAgo(ts) {
  const m = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 60000));
  return m < 1 ? 'hozirgina' : m < 60 ? `${m} daqiqa oldin` : `${Math.floor(m / 60)} soat oldin`;
}

// ---------- Telegram ----------
if (inTelegram) {
  tg.ready();
  tg.expand();
  try { tg.disableVerticalSwipes?.(); } catch {}
  document.documentElement.dataset.theme = tg.colorScheme === 'dark' ? 'dark' : 'light';
  tg.BackButton.onClick(() => {
    if ($('#addDlg').open) $('#addDlg').close();
    else if (state.picking) stopPick();
    else closeSheet();
  });
}

// ---------- Katta ekran (Telegram) ----------
if (inTelegram) {
  const btn = $('#btnExpand');
  const canFull = typeof tg.requestFullscreen === 'function' && tg.isVersionAtLeast?.('8.0');
  const desktop = ['tdesktop', 'macos', 'weba', 'webk', 'web'].includes(tg.platform);
  // Telefonda Mini App allaqachon butun ekran; tugma kompyuterda yoki to'liq ekran mumkin bo'lganda chiqadi
  if (canFull || desktop) {
    btn.hidden = false;
    btn.addEventListener('click', () => {
      if (canFull) {
        if (tg.isFullscreen) tg.exitFullscreen(); else tg.requestFullscreen();
      } else {
        tg.openLink(location.origin + location.pathname + location.search);
      }
    });
    tg.onEvent?.('fullscreenFailed', () => tg.openLink(location.origin + location.pathname + location.search));
    tg.onEvent?.('fullscreenChanged', () => btn.setAttribute('aria-pressed', !!tg.isFullscreen));
  }
}

// ---------- Filtr tugmalari ----------
function renderChips() {
  $('#chips').innerHTML =
    `<button class="chip all" data-cat="" aria-pressed="${state.cats.size === 0}">Hammasi</button>` +
    CATS.map(([id, icon, label, color]) =>
      `<button class="chip" data-cat="${id}" style="--c:${color}" aria-pressed="${state.cats.has(id)}"><span class="ic">${icon}</span>${label}</button>`
    ).join('');
}
$('#chips').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  const c = b.dataset.cat;
  if (!c) state.cats.clear();
  else if (state.cats.has(c)) state.cats.delete(c);
  else state.cats.add(c);
  renderChips();
  tg?.HapticFeedback?.selectionChanged();
  load();
});
renderChips();

$('#btnOpen').addEventListener('click', () => {
  state.openOnly = !state.openOnly;
  $('#btnOpen').setAttribute('aria-pressed', state.openOnly);
  tg?.HapticFeedback?.selectionChanged();
  draw();
});

// ---------- Pin rasmlari (kanvasda chiziladi) ----------
// st: 1 ochiq, 0 yopiq, 2 noma'lum
// ---------- Tarmoq do'konlari belgilari ----------
// Asl logotiplar emas: brend rangidagi oddiy harfli belgi (mualliflik huquqi buzilmaydi)
const BRANDS = [
  ['korzinka', /korzinka|корзинка/i, 'Korzinka', 'K', '#e30613'],
  ['makro', /\bmakro\b|\bмакро\b/i, 'Makro', 'M', '#d4002a'],
  ['havas', /\bhavas\b|\bхавас\b/i, 'Havas', 'H', '#00953a'],
  ['baraka', /\bbaraka\b|\bбарака\b/i, 'Baraka market', 'B', '#f28c00'],
  ['safia', /\bsafia\b|\bсафия\b/i, 'Safia', 'S', '#7a1f3d'],
  ['oxymed', /oxy ?med/i, 'Oxy Med', 'O+', '#0094d9'],
  ['03', /(^|\s|\+)03\b|сеть аптек \+?03/i, 'Apteka 03', '03', '#d71920'],
  ['grandpharm', /grand ?pharm/i, 'Grand Pharm', 'GP', '#1b8a5a'],
  ['arzonapteka', /arzon ?apteka/i, 'Arzon Apteka', 'A', '#00a651'],
  ['ozon', /\bozon\b|\bозон\b/i, 'Ozon', 'Oz', '#005bff'],
  ['uzum', /\buzum\b|\bузум\b/i, 'Uzum', 'U', '#7000ff'],
  ['boxberry', /boxberry/i, 'Boxberry', 'Bx', '#e6007e'],
  ['mcosmetic', /m ?cosmetic/i, 'M Cosmetic', 'MC', '#e5007d'],
  ['texnomart', /texnomart|техномарт/i, 'Texnomart', 'T', '#f5a800'],
  ['mediapark', /media ?park|медиапарк/i, 'Mediapark', 'MP', '#ff5a00'],
  ['idea', /^idea\b/i, 'Idea', 'i', '#0071bc'],
  ['999', /^999\b/i, '999', '999', '#c4161c'],
  ['legion', /\blegion\b/i, 'Legion', 'L', '#2b2b2b'],
  ['olma', /^olma\b/i, 'Olma', 'O', '#3aaa35'],
].map(([key, re, label, text, color]) => ({ key, re, label, text, color }));
const BRAND = Object.fromEntries(BRANDS.map((b) => [b.key, b]));
// Rasmiy logotiplar (faqat brend ruxsati bilan): docs/brands/logos.json -> { "korzinka": "korzinka.png" }
async function loadBrandLogos() {
  let manifest = {};
  try {
    const r = await fetch('brands/logos.json', { cache: 'no-cache' });
    if (r.ok) manifest = await r.json();
  } catch { /* logotiplarsiz davom etamiz */ }
  await Promise.all(Object.entries(manifest).map(([key, file]) => new Promise((done) => {
    const b = BRAND[key];
    if (!b || typeof file !== 'string') return done();
    const img = new Image();
    img.onload = () => { b.logo = `brands/${file}`; b.img = img; done(); };
    img.onerror = () => done();
    img.src = `brands/${file}`;
  })));
}
const brandLogosReady = loadBrandLogos();

function makeLogoPin(b, st) {
  const pr = 2, w = 44, h = 52;
  const c = document.createElement('canvas');
  c.width = w * pr; c.height = h * pr;
  const x = c.getContext('2d');
  x.scale(pr, pr);
  const cx = w / 2, cy = 20, r = 17;
  x.fillStyle = 'rgba(0,0,0,.18)';
  x.beginPath(); x.ellipse(cx, h - 3, 6, 2.5, 0, 0, Math.PI * 2); x.fill();
  x.globalAlpha = st === 0 ? 0.45 : 1;
  x.beginPath();
  x.arc(cx, cy, r, Math.PI * 0.78, Math.PI * 2.22);
  x.lineTo(cx, h - 5);
  x.closePath();
  x.fillStyle = b.color; x.strokeStyle = '#fff'; x.lineWidth = 2.5;
  x.fill(); x.stroke();
  // ichki oq doira va logotip (nisbatini saqlab, doiraga sig'diriladi)
  const ir = r - 3;
  x.beginPath(); x.arc(cx, cy, ir, 0, Math.PI * 2); x.fillStyle = '#fff'; x.fill();
  x.save(); x.beginPath(); x.arc(cx, cy, ir, 0, Math.PI * 2); x.clip();
  const box = ir * 1.6, k = Math.min(box / b.img.naturalWidth, box / b.img.naturalHeight);
  const iw = b.img.naturalWidth * k, ih = b.img.naturalHeight * k;
  x.drawImage(b.img, cx - iw / 2, cy - ih / 2, iw, ih);
  x.restore();
  x.globalAlpha = 1;
  if (st !== 2) {
    x.beginPath(); x.arc(cx + 13, cy - 13, 5.5, 0, Math.PI * 2);
    x.fillStyle = st === 1 ? '#16a34a' : '#e5484d'; x.fill();
    x.strokeStyle = '#fff'; x.lineWidth = 2; x.stroke();
  }
  return { width: c.width, height: c.height, data: x.getImageData(0, 0, c.width, c.height).data };
}

const brandOf = (s) => (s.name ? BRANDS.find((b) => b.re.test(s.name)) : null) || null;

function makeBrandPin(color, text, st) {
  const pr = 2, w = 44, h = 52;
  const c = document.createElement('canvas');
  c.width = w * pr; c.height = h * pr;
  const x = c.getContext('2d');
  x.scale(pr, pr);
  const cx = w / 2, cy = 20, r = 17;
  x.fillStyle = 'rgba(0,0,0,.18)';
  x.beginPath(); x.ellipse(cx, h - 3, 6, 2.5, 0, 0, Math.PI * 2); x.fill();
  x.beginPath();
  x.arc(cx, cy, r, Math.PI * 0.78, Math.PI * 2.22);
  x.lineTo(cx, h - 5);
  x.closePath();
  x.globalAlpha = st === 0 ? 0.45 : 1;
  x.fillStyle = color; x.strokeStyle = '#fff'; x.lineWidth = 2.5;
  x.fill(); x.stroke();
  x.fillStyle = '#fff';
  x.font = `800 ${text.length >= 3 ? 10 : text.length === 2 ? 12.5 : 16}px Inter, system-ui, sans-serif`;
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(text, cx, cy + 1);
  x.globalAlpha = 1;
  if (st !== 2) {
    x.beginPath(); x.arc(cx + 13, cy - 13, 5.5, 0, Math.PI * 2);
    x.fillStyle = st === 1 ? '#16a34a' : '#e5484d'; x.fill();
    x.strokeStyle = '#fff'; x.lineWidth = 2; x.stroke();
  }
  return { width: c.width, height: c.height, data: x.getImageData(0, 0, c.width, c.height).data };
}

function makePin(color, emoji, st) {
  const pr = 2, w = 44, h = 52;
  const c = document.createElement('canvas');
  c.width = w * pr; c.height = h * pr;
  const x = c.getContext('2d');
  x.scale(pr, pr);
  const cx = w / 2, cy = 20, r = 17;
  x.fillStyle = 'rgba(0,0,0,.18)';
  x.beginPath(); x.ellipse(cx, h - 3, 6, 2.5, 0, 0, Math.PI * 2); x.fill();
  x.beginPath();
  x.arc(cx, cy, r, Math.PI * 0.78, Math.PI * 2.22);
  x.lineTo(cx, h - 5);
  x.closePath();
  x.fillStyle = st === 0 ? '#9aa3a0' : color;
  x.strokeStyle = '#fff'; x.lineWidth = 2.5;
  x.fill(); x.stroke();
  x.beginPath(); x.arc(cx, cy, r - 4, 0, Math.PI * 2);
  x.fillStyle = '#fff'; x.fill();
  x.globalAlpha = st === 0 ? 0.55 : 1;
  x.font = '17px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.fillText(emoji, cx, cy + 1);
  x.globalAlpha = 1;
  if (st !== 2) {
    x.beginPath(); x.arc(cx + 13, cy - 13, 5.5, 0, Math.PI * 2);
    x.fillStyle = st === 1 ? '#16a34a' : '#e5484d'; x.fill();
    x.strokeStyle = '#fff'; x.lineWidth = 2; x.stroke();
  }
  return { width: c.width, height: c.height, data: x.getImageData(0, 0, c.width, c.height).data };
}

// ---------- Xarita ----------
const map = new maplibregl.Map({
  container: 'map',
  style: MAP_STYLE,
  center: DEFAULT_CENTER,
  zoom: 15,
  minZoom: 10,
  maxZoom: 19,
  attributionControl: { compact: true, customAttribution: "Do'konlar: © OpenStreetMap hissadorlari" },
});
window.__map = map;

const geolocate = new maplibregl.GeolocateControl({
  positionOptions: { enableHighAccuracy: true },
  trackUserLocation: false,
  showUserLocation: true,
  fitBoundsOptions: { maxZoom: 15.5 },
});
map.addControl(geolocate, 'bottom-right');
$('#btnLocate').addEventListener('click', () => { askAddress._shown = false; geolocate.trigger(); });
geolocate.on('error', () => {
  // Joylashuv o'chiq yoki ruxsat berilmagan: avval so'raymiz, keyin manzil qidiruvini ochamiz
  if (askAddress._shown) return;
  askAddress._shown = true;
  askAddress();
});

function openAddressSearch() {
  toggleSearch(true);
  searchInput.placeholder = 'Manzil: Chilonzor 9, Yunusobod 4, Olmazor metro…';
}

function askAddress() {
  const q = "Joylashuvingizni aniqlab bo'lmadi. Manzilni yozasizmi?";
  if (inTelegram && typeof tg.showConfirm === 'function' && tg.isVersionAtLeast?.('6.2')) {
    tg.showConfirm(q, (ok) => { if (ok) openAddressSearch(); });
    return;
  }
  const box = $('#geoAsk');
  box.hidden = false;
  box.querySelector('[data-yes]').onclick = () => { box.hidden = true; openAddressSearch(); };
  box.querySelector('[data-no]').onclick = () => { box.hidden = true; };
}

map.on('load', () => {
  // Uslubdagi POI belgilarini yashiramiz - bizning pinlar ko'rinsin
  for (const l of map.getStyle().layers) {
    if (/poi/i.test(l.id)) { map.setLayoutProperty(l.id, 'visibility', 'none'); continue; }
    // Yozuvlar: o'zbekcha nom, bo'lmasa mahalliy nom
    if (l.type === 'symbol' && /name/.test(JSON.stringify(l.layout?.['text-field'] ?? ''))) {
      map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:uz'], ['get', 'name'], ['get', 'name:latin']]);
    }
  }
  // Manba yozuvini kichik ⓘ belgisiga yig'amiz
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  for (const [id, icon, , color] of CATS) {
    for (const st of [0, 1, 2]) map.addImage(`pin-${id}-${st}`, makePin(color, icon, st), { pixelRatio: 2 });
  }
  for (const b of BRANDS) {
    for (const st of [0, 1, 2]) map.addImage(`brand-${b.key}-${st}`, makeBrandPin(b.color, b.text, st), { pixelRatio: 2 });
  }
  // Logotiplar yuklangach, harfli belgilar o'rniga logotipli pinlar
  brandLogosReady.then(() => {
    for (const b of BRANDS) {
      if (!b.img) continue;
      for (const st of [0, 1, 2]) {
        const id = `brand-${b.key}-${st}`;
        if (map.hasImage(id)) map.removeImage(id);
        map.addImage(id, makeLogoPin(b, st), { pixelRatio: 2 });
      }
    }
    draw();
  });

  map.addSource('shops', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const colorExpr = ['match', ['get', 'category'], ...CATS.flatMap(([id, , , c]) => [id, c]), '#6b7280'];
  map.addLayer({
    id: 'shops-dot', type: 'circle', source: 'shops', maxzoom: 14.5,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3, 14.5, 6],
      'circle-color': ['case', ['==', ['get', 'st'], 0], '#9aa3a0', colorExpr],
      'circle-stroke-width': 1.5, 'circle-stroke-color': '#fff',
    },
  });
  map.addLayer({
    id: 'shops-sel', type: 'circle', source: 'shops', filter: ['==', ['get', 'id'], -1],
    paint: { 'circle-radius': 24, 'circle-color': 'rgba(14,124,102,.18)', 'circle-stroke-width': 2, 'circle-stroke-color': '#0e7c66', 'circle-translate': [0, -26] },
  });
  map.addLayer({
    id: 'shops-pin', type: 'symbol', source: 'shops', minzoom: 14.5,
    layout: {
      'icon-image': ['get', 'icon'],
      'icon-anchor': 'bottom',
      'icon-size': ['interpolate', ['linear'], ['zoom'], 14.5, 0.75, 17, 1],
      'icon-allow-overlap': true,
      'symbol-sort-key': ['get', 'sort'],
      'text-field': ['step', ['zoom'], '', 16.5, ['get', 'title']],
      'text-font': ['Noto Sans Regular'],
      'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 0.3], 'text-max-width': 9, 'text-optional': true,
    },
    paint: { 'text-color': '#1f2a26', 'text-halo-color': '#ffffff', 'text-halo-width': 1.6 },
  });

  for (const layer of ['shops-dot', 'shops-pin']) {
    map.on('click', layer, (e) => {
      if (state.picking) return;
      const s = state.shops.find((x) => x.id === e.features[0].properties.id);
      if (s) openSheet(s);
    });
    map.on('mouseenter', layer, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', layer, () => (map.getCanvas().style.cursor = ''));
  }
  map.on('click', (e) => {
    if (state.picking || $('#sheet').hidden) return;
    const hit = map.queryRenderedFeatures(e.point, { layers: ['shops-dot', 'shops-pin'] });
    if (!hit.length) closeSheet();
  });

  load();
  openFromLink().then((handled) => {
    if (!handled && 'geolocation' in navigator) geolocate.trigger();
  });
});

map.on('moveend', () => {
  clearTimeout(load._t);
  load._t = setTimeout(load, 250);
});
map.on('error', (e) => console.warn('map', e?.error?.message || e));

// ---------- Ma'lumot yuklash ----------
let loadSeq = 0;
function showHint(text) {
  const h = $('#hint');
  h.textContent = text || '';
  h.hidden = !text;
}
async function load() {
  if (!map.getSource('shops')) return;
  if (map.getZoom() < 13) {
    showHint("Do'konlarni ko'rish uchun yaqinlashtiring");
    state.shops = [];
    draw();
    return;
  }
  const c = map.getCenter();
  const radius = Math.min(5000, Math.ceil(c.distanceTo(map.getBounds().getNorthEast())));
  const seq = ++loadSeq;
  $('#spin').hidden = false;
  try {
    const rows = await rpc('nearby_shops', {
      p_lat: c.lat, p_lng: c.lng, p_radius_m: radius,
      p_categories: state.cats.size ? [...state.cats] : null, p_limit: 500,
    });
    if (seq !== loadSeq) return;
    state.shops = rows;
    draw();
  } catch (err) {
    if (seq !== loadSeq) return;
    console.error(err);
    toast("Do'konlarni yuklab bo'lmadi. Internetni tekshiring.");
  } finally {
    if (seq === loadSeq) $('#spin').hidden = true;
  }
}

function draw() {
  const src = map.getSource('shops');
  if (!src) return;
  const feats = [];
  let open = 0;
  for (const s of state.shops) {
    const st = statusOf(s);
    if (st.open === true) open++;
    if (state.openOnly && st.open !== true) continue;
    const code = st.open === true ? 1 : st.open === false ? 0 : 2;
    const b = brandOf(s);
    feats.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
      properties: {
        id: s.id, category: s.category, title: realName(s) || '', st: code, sort: (code === 1 ? 4 : code === 2 ? 2 : 0) + (b ? 1 : 0),
        icon: b ? `brand-${b.key}-${code}` : `pin-${s.category}-${code}`,
      },
    });
  }
  src.setData({ type: 'FeatureCollection', features: feats });

  const n = state.shops.length;
  $('#count').textContent = !n ? "Yaqin atrofdagi do'konlar"
    : state.openOnly ? `${feats.length} ta do'kon hozir ochiq`
    : `${n}${n >= 500 ? '+' : ''} ta do'kon · ${open} tasi ochiq`;

  if (map.getZoom() < 13) return;
  if (state.openOnly && n && !feats.length) showHint("Bu yerda ochiqligi ma'lum do'kon yo'q");
  else if (!n) showHint("Bu atrofda do'kon topilmadi");
  else showHint('');
}

// ---------- Do'kon kartochkasi ----------
function openSheet(s) {
  state.selectedId = s.id;
  map.setFilter('shops-sel', ['==', ['get', 'id'], s.id]);
  const st = statusOf(s);
  const cat = CAT[s.category] || CAT.boshqa;
  const today = todayText(s.opening_hours);
  const week = weekText(s.opening_hours);
  const todayIdx = (new Date(Date.now() + 5 * 3600e3).getUTCDay() + 6) % 7;
  const cls = st.open === true ? 'open' : st.open === false ? 'closed' : 'unknown';
  const label = st.open === true ? 'Hozir ochiq' : st.open === false ? 'Hozir yopiq' : "Holati noma'lum";
  const note = st.by === 'owner' ? `Do'kondor belgiladi · ${minutesAgo(s.owner_status_at)}`
    : st.by === 'report' ? `Foydalanuvchi belgiladi · ${minutesAgo(s.reported_at)}`
    : st.by === 'hours' ? "Ish vaqti jadvali bo'yicha"
    : "Bilsangiz, pastda belgilab qo'ying";
  const dest = `${s.lat},${s.lng}`;
  const brand = brandOf(s);
  const sub = [brand ? `${brand.label} tarmog'i` : realName(s) ? shopKind(s) : cat.label, s.distance_m != null && `${distText(s.distance_m)} uzoqlikda`].filter(Boolean).join(' · ');

  $('#sheet').innerHTML = `
    <div class="grip"></div>
    <button class="close" id="sheetClose" aria-label="Yopish">✕</button>
    <div class="head">
      ${brand?.logo ? `<div class="avatar logo"><img src="${brand.logo}" alt="${esc(brand.label)}"></div>` : brand ? `<div class="avatar brand" style="--b:${brand.color}">${esc(brand.text)}</div>` : `<div class="avatar" style="--c:${cat.color}">${cat.icon}</div>`}
      <div>
        <h2>${esc(shopTitle(s))}</h2>
        <div class="sub">${esc(sub)}</div>
        ${s.owner_verified ? `<div class="verified">✔ Do'kondor tasdiqlagan</div>` : ''}
      </div>
    </div>
    <span class="badge ${cls}"><span class="dot"></span>${label}</span>
    <div class="note">${esc(note)}${s.last_confirmed_at ? ` · <span class="ok">✓ Tasdiqlangan ${esc(daysAgo(s.last_confirmed_at))}</span>` : ''}</div>
    ${s.owner_note ? `<div class="ownernote"><small>📢 Do'kondordan</small>${esc(s.owner_note)}</div>` : ''}
    <div class="cards">
      <div class="card"><div class="i">🕒</div><div class="t">
        <small>Ish vaqti</small>
        ${today ? `<b>Bugun: ${esc(today)}</b>` : s.opening_hours ? `<span>${esc(s.opening_hours)}</span>` : `<span>Ko'rsatilmagan</span>`}
        ${week && week.length > 1 ? `<div class="week">${week.map(([d, t], i) =>
          `<span class="d ${i === todayIdx ? 'today' : ''}">${d}</span><span class="${i === todayIdx ? 'today' : ''}">${esc(t)}</span>`).join('')}</div>` : ''}
        ${s.opening_hours && !answered(s.id, 'opening_hours') ? `<button class="linkbtn" data-q-open="opening_hours">✏️ Noto'g'rimi? Tuzating</button>` : ''}
      </div></div>
      ${s.address ? `<div class="card"><div class="i">📍</div><div class="t"><small>Manzil</small>${esc(s.address)}</div></div>` : ''}
      ${s.phone ? `<div class="card"><div class="i">📞</div><div class="t"><small>Telefon</small><a href="tel:${esc(s.phone.replace(/[^\d+]/g, ''))}">${esc(s.phone)}</a></div></div>` : ''}
    </div>
    ${questsHTML(s)}
    <div class="ask">
      <p>Hozir ochiqmi?<small>Belgingiz 3 soat davomida boshqalarga yordam beradi</small></p>
      <div class="row">
        <button class="btn open ${st.by === 'report' && st.open ? 'on' : ''}" data-report="1">✓ Ochiq</button>
        <button class="btn closed ${st.by === 'report' && st.open === false ? 'on' : ''}" data-report="0">✕ Yopiq</button>
      </div>
    </div>
    <div class="links">
      <a class="btn soft" target="_blank" rel="noopener" href="https://yandex.uz/maps/?rtext=~${dest}&rtt=pd">🧭 Yandex</a>
      <a class="btn soft" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${dest}">🗺 Google</a>
    </div>
    <div class="links">
      <button class="btn share" id="shareShop">📤 Do'stlarga ulashish</button>
    </div>
    ${s.owner_verified ? '' : `<div class="links"><button class="btn soft claim" id="claimShop">🏪 Bu sizning do'koningizmi? Boshqaring</button></div>`}
    ${s.osm_shop ? `<div class="osm">Ma'lumot manbasi: OpenStreetMap</div>` : ''}
  `;
  $('#sheet').hidden = false;
  $('#sheet').scrollTop = 0;
  if (inTelegram) tg.BackButton.show();
}

// ---------- Manzil qidirish (OpenStreetMap Nominatim, faqat Toshkent) ----------
const searchForm = $('#searchForm'), searchInput = $('#searchInput'), searchResults = $('#searchResults');
function toggleSearch(open = searchForm.hidden) {
  searchForm.hidden = !open;
  if (!open) searchResults.hidden = true;
  $('#btnSearch').setAttribute('aria-expanded', open);
  document.body.classList.toggle('searching', open);
  if (open) setTimeout(() => searchInput.focus(), 50);
}
$('#btnSearch').addEventListener('click', () => toggleSearch());

let lastSearchAt = 0;
const PLACE_KIND = { mahalla: ['🏘', 'Mahalla / kvartal'], metro: ['🚇', 'Metro bekati'], kocha: ['🛣', "Ko'cha"], joy: ['📍', 'Joy'] };

// Avval o'zimizning manzil bazasi, kam natija bo'lsa OpenStreetMap Nominatim
async function findPlaces(q) {
  let out = [];
  try {
    const own = await rpc('search_places', { p_q: q, p_limit: 6 });
    const want = /metro|метро/i.test(q) ? 'metro' : /bozor|рынок|базар/i.test(q) ? 'joy' : '';
    const sorted = want ? [...(own || [])].sort((a, b) => (b.kind === want) - (a.kind === want)) : (own || []);
    out = sorted.map((p) => ({
      lat: p.lat, lng: p.lng, title: p.name,
      icon: (PLACE_KIND[p.kind] || PLACE_KIND.joy)[0], sub: (PLACE_KIND[p.kind] || PLACE_KIND.joy)[1] + ', Toshkent',
    }));
  } catch { /* baza hali tayyor bo'lmasa */ }
  if (out.length >= 3) return out;
  const u = new URL('https://nominatim.openstreetmap.org/search');
  Object.entries({ q, format: 'jsonv2', limit: '6', countrycodes: 'uz', viewbox: '69.05,41.45,69.50,41.15', bounded: '1', 'accept-language': 'uz' })
    .forEach(([k, v]) => u.searchParams.set(k, v));
  try {
    const r = await fetch(u);
    const rows = r.ok ? await r.json() : [];
    for (const x of rows) {
      const parts = String(x.display_name).split(',').map((t) => t.trim());
      if (out.some((o) => o.title === parts[0])) continue;
      out.push({ lat: +x.lat, lng: +x.lon, title: parts[0], icon: '📍', sub: parts.slice(1, 3).join(', ') });
    }
  } catch { /* tarmoq xatosi */ }
  return out.slice(0, 8);
}
searchForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = searchInput.value.trim();
  if (q.length < 3) return toast('Kamida 3 ta harf yozing');
  if (Date.now() - lastSearchAt < 1100) return; // Nominatim qoidasi: soniyasiga 1 ta so'rov
  lastSearchAt = Date.now();
  searchInput.blur();
  $('#spin').hidden = false;
  try {
    const rows = await findPlaces(q);
    searchResults.innerHTML = rows.length ? rows.map((x, i) =>
      `<li><button data-i="${i}">${x.icon}<span>${esc(x.title)}<small>${esc(x.sub)}</small></span></button></li>`
    ).join('') : `<li class="empty">Hech narsa topilmadi. Aniqroq yozib ko'ring: "Chilonzor 9 kvartal", "Yunusobod 4".</li>`;
    searchResults._rows = rows;
    searchResults.hidden = false;
  } catch {
    toast("Qidiruv ishlamadi. Internetni tekshiring.");
  } finally {
    $('#spin').hidden = true;
  }
});
searchResults.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-i]');
  if (!b) return;
  const x = searchResults._rows[+b.dataset.i];
  closeSheet();
  map.flyTo({ center: [x.lng, x.lat], zoom: 16, duration: 900 });
  toggleSearch(false);
});

// ---------- Ulashish va havola orqali ochish ----------
const BOT = 'mahallouz_bot';

async function shareShop(s) {
  const link = `https://t.me/${BOT}?start=shop_${s.id}`;
  const text = `🏪 ${shopTitle(s)} — Mahallo'da ko'ring: ish vaqti, hozir ochiqmi, yo'l`;
  if (inTelegram) {
    tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(text)}`);
    return;
  }
  if (navigator.share) {
    try { await navigator.share({ title: shopTitle(s), text, url: link }); return; } catch (e) { if (e?.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(`${text}\n${link}`); toast('Havola nusxalandi 📋'); }
  catch { prompt('Havolani nusxalang:', link); }
}

// ?shop=123  yoki  ?lat=..&lng=..  (Telegram'da start_param: s123)
async function openFromLink() {
  const q = new URLSearchParams(location.search);
  const sp = tg?.initDataUnsafe?.start_param || '';
  const shopId = +(q.get('shop') || (/^s(\d+)$/.exec(sp)?.[1]) || 0);
  if (shopId) {
    try {
      const rows = await rpc('get_shop', { p_id: shopId });
      const s = rows?.[0];
      if (s) {
        map.jumpTo({ center: [s.lng, s.lat], zoom: 17 });
        if (!state.shops.some((x) => x.id === s.id)) state.shops.push(s);
        openSheet(s);
        return true;
      }
      toast("Bu do'kon topilmadi");
    } catch { /* oddiy rejimda davom etamiz */ }
  }
  const lat = parseFloat(q.get('lat')), lng = parseFloat(q.get('lng'));
  if (lat > 40 && lat < 42 && lng > 68 && lng < 71) {
    map.jumpTo({ center: [lng, lat], zoom: 15.5 });
    return true;
  }
  return false;
}

// ---------- Bir bosishli savollar ----------
const HOURS_PRESETS = [
  ['Mo-Su 08:00-22:00', '08:00–22:00'],
  ['Mo-Su 09:00-21:00', '09:00–21:00'],
  ['Mo-Su 07:00-23:00', '07:00–23:00'],
  ['Mo-Sa 09:00-18:00', 'Du–Sh 09:00–18:00'],
  ['24/7', '24 soat'],
];

function answered(id, field) {
  try { return Date.now() - (+localStorage.getItem(`q:${id}:${field}`) || 0) < 24 * 3600e3; } catch { return false; }
}
function markAnswered(id, field) {
  try { localStorage.setItem(`q:${id}:${field}`, String(Date.now())); } catch {}
}
function daysAgo(ts) {
  const d = Math.floor((Date.now() - new Date(ts).getTime()) / 86400e3);
  return d <= 0 ? 'bugun' : d === 1 ? 'kecha' : `${d} kun oldin`;
}

function hoursQuest(title) {
  return `
    <div class="quest" data-quest="opening_hours">
      <p>🕒 ${title}</p>
      <div class="qchips">
        ${HOURS_PRESETS.map(([v, l]) => `<button class="qchip" data-q="opening_hours" data-v="${v}">${l}</button>`).join('')}
        <button class="qchip ghost" data-q-other>Boshqa vaqt…</button>
      </div>
      <div class="qother" hidden>
        <div class="row">
          <label class="time"><small>Ochiladi</small><input type="time" id="qFrom" value="08:00"></label>
          <label class="time"><small>Yopiladi</small><input type="time" id="qTo" value="22:00"></label>
        </div>
        <button class="btn primary" data-q-save-hours>Saqlash</button>
      </div>
    </div>`;
}

function questsHTML(s) {
  const out = [];
  if (!realName(s) && !answered(s.id, 'name')) {
    out.push(`
      <div class="quest" data-quest="name">
        <p>🏷 Bu do'konning nomini bilasizmi?<small>Peshtoqda yozilgan nomni kiriting</small></p>
        <div class="qrow">
          <input type="text" id="qName" maxlength="80" placeholder="Masalan: Baraka market" autocomplete="off">
          <button class="btn primary" data-q-save-name>Saqlash</button>
        </div>
      </div>`);
  }
  if (!s.opening_hours && !answered(s.id, 'opening_hours')) out.push(hoursQuest('Ish vaqtini bilasizmi?'));
  if (!s.phone && !answered(s.id, 'phone')) {
    out.push(`
      <div class="quest" data-quest="phone">
        <p>📞 Telefon raqamini bilasizmi?</p>
        <div class="qrow">
          <input type="tel" id="qPhone" inputmode="tel" placeholder="+998 90 123 45 67" autocomplete="off">
          <button class="btn primary" data-q-save-phone>Saqlash</button>
        </div>
      </div>`);
  }
  const fresh = s.last_confirmed_at && Date.now() - new Date(s.last_confirmed_at).getTime() < 30 * 86400e3;
  if (!fresh && !answered(s.id, 'exists')) {
    out.push(`
      <div class="quest" data-quest="exists">
        <p>📍 Bu do'kon hali ham shu yerdami?${s.closed_votes ? `<small>${s.closed_votes} kishi "yopilgan" dedi</small>` : ''}</p>
        <div class="row">
          <button class="btn open" data-q="exists" data-v="yes">✓ Ha, bor</button>
          <button class="btn closed" data-q="exists" data-v="no">✕ Yopilgan</button>
        </div>
      </div>`);
  }
  if (!out.length) return '';
  return `<div class="quests"><div class="qhead">Yordam bering · ${out.length} ta savol</div>${out.join('')}</div>`;
}

async function sendEdit(field, value, btn) {
  const id = state.selectedId;
  const s = state.shops.find((x) => x.id === id);
  if (btn) btn.disabled = true;
  try {
    const res = await rpc('suggest_edit', { p_shop_id: id, p_field: field, p_value: value });
    markAnswered(id, field);
    tg?.HapticFeedback?.notificationOccurred('success');
    if (res === 'yashirildi') {
      state.shops = state.shops.filter((x) => x.id !== id);
      closeSheet(); draw();
      toast("Rahmat! Do'kon yopilgan deb belgilandi va xaritadan olindi.");
      return;
    }
    if (s && res === 'saqlandi') {
      if (field === 'opening_hours') s.opening_hours = value;
      if (field === 'name') s.name = value.replace(/\s+/g, ' ');
      if (field === 'phone') s.phone = value.replace(/[^\d+]/g, '').replace(/^(\d{9})$/, '+998$1');
      s.last_confirmed_at = new Date().toISOString();
      if (field === 'exists') s.closed_votes = 0;
      draw();
    }
    if (s && res === 'qabul_qilindi' && field === 'exists') s.closed_votes = (s.closed_votes || 0) + 1;
    toast(res === 'saqlandi' ? 'Rahmat! Ma\'lumot yangilandi ✅'
      : field === 'exists' ? 'Rahmat! Yana boshqalar tasdiqlasa, xaritadan olinadi.'
      : 'Rahmat! Yana bir kishi tasdiqlasa, yangilanadi 👍');
    if (s) openSheet(s);
  } catch (err) {
    if (btn) btn.disabled = false;
    toast(/suggest_edit|Could not find|404/.test(err.message) ? 'Bu funksiya tez orada ishga tushadi' : err.message);
  }
}

function closeSheet() {
  $('#sheet').hidden = true;
  state.selectedId = null;
  if (map.getLayer('shops-sel')) map.setFilter('shops-sel', ['==', ['get', 'id'], -1]);
  if (inTelegram) tg.BackButton.hide();
}

$('#sheet').addEventListener('click', async (e) => {
  if (e.target.closest('#sheetClose')) return closeSheet();
  if (e.target.closest('#claimShop')) {
    const link = `https://t.me/${BOT}?start=claim_${state.selectedId}`;
    if (inTelegram) { tg.openTelegramLink(link); tg.close?.(); } else window.open(link, '_blank');
    return;
  }
  if (e.target.closest('#shareShop')) {
    const s = state.shops.find((x) => x.id === state.selectedId);
    if (s) shareShop(s);
    return;
  }

  // Bir bosishli savollar
  const q = e.target.closest('[data-q]');
  if (q) return sendEdit(q.dataset.q, q.dataset.v, q);
  if (e.target.closest('[data-q-other]')) {
    const box = e.target.closest('.quest').querySelector('.qother');
    box.hidden = !box.hidden;
    return;
  }
  if (e.target.closest('[data-q-save-hours]')) {
    const from = $('#qFrom').value, to = $('#qTo').value;
    if (!from || !to) return toast('Vaqtni tanlang');
    return sendEdit('opening_hours', `Mo-Su ${from}-${to}`, e.target.closest('button'));
  }
  if (e.target.closest('[data-q-save-name]')) {
    const v = $('#qName').value.trim();
    if (v.length < 2) return toast('Nomni yozing');
    return sendEdit('name', v, e.target.closest('button'));
  }
  if (e.target.closest('[data-q-save-phone]')) {
    const v = $('#qPhone').value.trim();
    if (v.replace(/\D/g, '').length < 7) return toast('Telefon raqamini to\'liq yozing');
    return sendEdit('phone', v, e.target.closest('button'));
  }
  if (e.target.closest('[data-q-open]')) {
    const btn = e.target.closest('[data-q-open]');
    btn.insertAdjacentHTML('afterend', hoursQuest('To\'g\'ri ish vaqtini tanlang'));
    btn.remove();
    return;
  }

  const b = e.target.closest('[data-report]');
  if (!b) return;
  const id = state.selectedId;
  const isOpen = b.dataset.report === '1';
  const key = 'rep:' + id;
  try {
    const last = +localStorage.getItem(key) || 0;
    if (Date.now() - last < 30 * 60 * 1000) return toast("Rahmat! Bu do'konni yaqinda belgilagansiz.");
  } catch {}
  b.disabled = true;
  try {
    await rpc('report_status', { p_shop_id: id, p_is_open: isOpen });
    try { localStorage.setItem(key, String(Date.now())); } catch {}
    const s = state.shops.find((x) => x.id === id);
    if (s) { s.reported_open = isOpen; s.reported_at = new Date().toISOString(); openSheet(s); draw(); }
    tg?.HapticFeedback?.notificationOccurred('success');
    toast('Rahmat! Belgingiz saqlandi 🙌');
  } catch (err) {
    toast("Saqlab bo'lmadi: " + err.message);
    b.disabled = false;
  }
});

// ---------- Do'kon qo'shish ----------
function startPick() {
  closeSheet();
  state.picking = true;
  document.body.classList.add('picking');
  $('#pickBar').hidden = false;
  if (inTelegram) tg.BackButton.show();
  if (map.getZoom() < 16.5) map.easeTo({ zoom: 17.5, duration: 500 });
}
function stopPick() {
  state.picking = false;
  document.body.classList.remove('picking');
  $('#pickBar').hidden = true;
  if (inTelegram) tg.BackButton.hide();
}
$('#btnAdd').addEventListener('click', startPick);
$('#pickCancel').addEventListener('click', stopPick);

const dlg = $('#addDlg');
const form = $('#addForm');
$('#addCats').innerHTML = CATS.map(([id, icon, label], i) =>
  `<label><input type="radio" name="category" value="${id}" ${i === 0 ? 'checked' : ''}><span><b>${icon}</b>${label}</span></label>`).join('');

function syncTimes() { $('#times').hidden = form.hmode.value !== 'times'; }
form.addEventListener('change', (e) => { if (e.target.name === 'hmode') syncTimes(); });

$('#pickOk').addEventListener('click', () => {
  form.reset();
  $('#addErr').hidden = true;
  syncTimes();
  dlg.showModal();
});
$('#addCancel').addEventListener('click', () => dlg.close());
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const c = map.getCenter();
  const mode = form.hmode.value;
  const hours = mode === 'allday' ? '24/7'
    : mode === 'times' && form.from.value && form.to.value ? `Mo-Su ${form.from.value}-${form.to.value}` : null;
  const btn = form.querySelector('[type=submit]');
  btn.disabled = true;
  try {
    await rpc('add_shop', {
      p_name: form.elements.namedItem('name').value.trim(), p_category: form.category.value,
      p_lat: c.lat, p_lng: c.lng, p_opening_hours: hours,
    });
    dlg.close();
    stopPick();
    tg?.HapticFeedback?.notificationOccurred('success');
    toast("Rahmat! Do'kon xaritaga qo'shildi 🎉");
    load();
  } catch (err) {
    $('#addErr').textContent = err.message;
    $('#addErr').hidden = false;
  } finally {
    btn.disabled = false;
  }
});
