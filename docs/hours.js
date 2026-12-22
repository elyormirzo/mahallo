// OSM "opening_hours" qatorini sodda tahlil qilish.
// Toshkentda eng ko'p uchraydigan ko'rinishlarni qo'llaydi:
//   "24/7", "Mo-Su 08:00-23:00", "Mo-Sa 09:00-13:00,14:00-18:00; Su off", "8:00-20:00"
// Tushunilmagan qator uchun null qaytaradi (holat noma'lum).

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const DAY_UZ = ['Du', 'Se', 'Ch', 'Pa', 'Ju', 'Sh', 'Ya'];

function parseTime(t) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return null;
  const h = +m[1], min = +m[2];
  if (h > 24 || min > 59) return null;
  return h * 60 + min;
}

function parseDays(sel) {
  // "Mo-Fr,Su" -> [0,1,2,3,4,6]
  const out = new Set();
  for (const part of sel.split(',')) {
    const p = part.trim();
    if (!p) continue;
    const r = /^([A-Z][a-z])(?:-([A-Z][a-z]))?$/.exec(p);
    if (!r) return null;
    const a = DAYS.indexOf(r[1]);
    const b = r[2] ? DAYS.indexOf(r[2]) : a;
    if (a < 0 || b < 0) return null;
    for (let i = a; ; i = (i + 1) % 7) {
      out.add(i);
      if (i === b) break;
    }
  }
  return [...out];
}

// Turli yozuvlarni standart ko'rinishga keltirish:
// "PH,Mo-Su 08:00-22:00+", "7/24", "Пн-Сб 09:00-20:00, Вс 13:00-20:00", "Har kuni 08:00 dan 24:00 gacha"
const RU_DAYS = { 'пн': 'Mo', 'вт': 'Tu', 'ср': 'We', 'чт': 'Th', 'пт': 'Fr', 'сб': 'Sa', 'вс': 'Su' };
function normalize(str) {
  let s = str.trim();
  if (/^(7\/24|24\/7|24 ?soat|kruglosutochno|круглосуточно)$/i.test(s)) return '24/7';
  const har = /^har kuni\s+(\d{1,2}[:.]\d{2})\s*(?:dan|-)\s*(\d{1,2}[:.]\d{2})\s*(?:gacha)?$/i.exec(s);
  if (har) return `Mo-Su ${har[1].replace('.', ':')}-${har[2].replace('.', ':')}`;
  s = s.replace(/(пн|вт|ср|чт|пт|сб|вс)/gi, (m) => RU_DAYS[m.toLowerCase()]);
  s = s.replace(/(\d{1,2}:\d{2})\+/g, '$1');                 // "22:00+" -> "22:00"
  s = s.replace(/\bPH\s*,\s*/g, '').replace(/,\s*PH\b/g, ''); // bayram belgisi
  s = s.replace(/([A-Z][a-z])\s*:\s+/g, '$1 ');                // "Mo-Sa : 09:00"
  s = s.replace(/(\d)\s*-\s*(\d)/g, '$1-$2');                  // "09:00 - 18:00"
  s = s.replace(/(\d),\s*(?=[A-Z][a-z](?:-[A-Z][a-z])?\s+\d)/g, '$1; '); // "18:00, Sa 10:00-14:00"
  return s;
}

// Natija: week[0..6] = [[start,end],...] daqiqalarda (end > 1440 bo'lishi mumkin - yarim tundan keyin)
export function parseHours(str) {
  if (!str || typeof str !== 'string') return null;
  const s = normalize(str);
  if (s === '24/7') return { always: true };
  const week = Array.from({ length: 7 }, () => []); // ko'rsatilmagan kunlar - yopiq
  let any = false;
  for (let rule of s.split(';')) {
    rule = rule.trim();
    if (!rule) continue;
    if (/^PH\b/.test(rule)) continue; // bayramlar - e'tiborsiz
    let days = [0, 1, 2, 3, 4, 5, 6];
    let rest = rule;
    const dm = /^((?:[A-Z][a-z](?:-[A-Z][a-z])?\s*,?\s*)+?)(?:,\s*PH)?\s+(\d.*|off|closed|24\/7)$/i.exec(rule);
    if (dm) {
      days = parseDays(dm[1].replace(/\s+/g, ''));
      if (!days) return null;
      rest = dm[2].trim();
    }
    let spans = [];
    if (/^(off|closed)$/i.test(rest)) {
      spans = [];
    } else if (rest === '24/7' || rest === '00:00-24:00') {
      spans = [[0, 1440]];
    } else {
      for (const r of rest.split(',')) {
        const [a, b] = r.split('-');
        if (b === undefined) return null;
        const st = parseTime(a), en0 = parseTime(b);
        if (st === null || en0 === null) return null;
        const en = en0 <= st ? en0 + 1440 : en0;
        spans.push([st, en]);
      }
    }
    for (const d of days) week[d] = spans;
    any = true;
  }
  if (!any) return null;
  return { week };
}

function tashkentNow(date = new Date()) {
  // Toshkent: UTC+5, yozgi vaqt yo'q
  const t = new Date(date.getTime() + 5 * 3600 * 1000);
  const day = (t.getUTCDay() + 6) % 7; // Du=0
  return { day, min: t.getUTCHours() * 60 + t.getUTCMinutes() };
}

// true / false / null (noma'lum)
export function isOpenNow(str, date) {
  const p = parseHours(str);
  if (!p) return null;
  if (p.always) return true;
  const { day, min } = tashkentNow(date);
  const today = p.week[day];
  if (today && today.some(([a, b]) => min >= a && min < b)) return true;
  const yday = p.week[(day + 6) % 7];
  if (yday && yday.some(([, b]) => b > 1440 && min < b - 1440)) return true;
  return false;
}

function fmt(m) {
  m = m % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

// Bugungi ish vaqti matni: "08:00–23:00", "Dam olish kuni", "24 soat"
export function todayText(str, date) {
  const p = parseHours(str);
  if (!p) return null;
  if (p.always) return '24 soat, har kuni';
  const { day } = tashkentNow(date);
  const t = p.week[day];
  if (t === null) return null;
  if (!t.length) return 'Bugun dam olish kuni';
  if (t.length === 1 && t[0][0] === 0 && t[0][1] === 1440) return '24 soat';
  return t.map(([a, b]) => fmt(a) + '–' + fmt(b)).join(', ');
}

// Butun hafta jadvali (sheet uchun)
export function weekText(str) {
  const p = parseHours(str);
  if (!p) return null;
  if (p.always) return [['Har kuni', '24 soat']];
  return p.week.map((t, i) => [
    DAY_UZ[i],
    t === null ? '—' : !t.length ? 'Dam olish' : t.map(([a, b]) => fmt(a) + '–' + fmt(b)).join(', '),
  ]);
}
