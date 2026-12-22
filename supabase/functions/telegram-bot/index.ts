// Mahallo Telegram boti (@mahallouz_bot)
// Supabase Edge Function. Bot tokeni Supabase Secrets'dagi TELEGRAM_BOT_TOKEN'dan olinadi.
//
// Sozlash: funksiyani joylab, JWT tekshiruvini o'chiring va brauzerda bir marta oching:
//   https://<loyiha>.supabase.co/functions/v1/telegram-bot?setup=1
// Holat:          ...?info=1
// Haftalik hisobot (dushanba, GitHub Actions chaqiradi): ...?digest=1

const TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
// Ochiq (publishable) kalit - faqat o'qish uchun, maxfiy emas
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || 'sb_publishable_bBeFicSZ0Tj7WRCZe_24Mg_e4MxSw-W';
// Service role kaliti Supabase tomonidan funksiyaga avtomatik beriladi (guruhlar jadvali uchun)
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
// Admin (do'kondor so'rovlarini tasdiqlaydi): Supabase Secrets'da ADMIN_CHAT_ID (botga /id yozib bilib olinadi)
const ADMIN_CHAT_ID = Number(Deno.env.get('ADMIN_CHAT_ID') ?? 0);
const SITE = 'https://elyormirzo.github.io/mahallo/';
const BOT = 'mahallouz_bot';
// Supabase'dagi funksiya nomi (katta-kichik harf muhim)
const FN_NAME = Deno.env.get('MAHALLO_BOT_FN') || 'telegram-bot';
const FN_URL = `${SUPABASE_URL}/functions/v1/${FN_NAME}`;

const CAT_ICON: Record<string, string> = {
  'oziq-ovqat': '🛒', 'non-shirinlik': '🥖', 'dorixona': '💊', 'gosht-sut': '🥩',
  'meva-sabzavot': '🍎', 'bozor': '🧺', 'kiyim': '👕', 'elektronika': '📱',
  'uy-qurilish': '🔨', 'gozallik': '💄', 'avto': '🚗', 'boshqa': '🏪',
};
const CAT_LABEL: Record<string, string> = {
  'oziq-ovqat': "Oziq-ovqat do'koni", 'non-shirinlik': 'Non va shirinlik', 'dorixona': 'Dorixona',
  'gosht-sut': "Go'sht va sut", 'meva-sabzavot': 'Meva-sabzavot', 'bozor': 'Bozor', 'kiyim': 'Kiyim',
  'elektronika': 'Elektronika', 'uy-qurilish': 'Uy va qurilish', 'gozallik': "Go'zallik", 'avto': 'Avto',
  'boshqa': "Do'kon",
};

type Shop = {
  id: number; name: string | null; category: string; address: string | null; phone: string | null;
  opening_hours: string | null; lat: number; lng: number; distance_m: number;
  reported_open: boolean | null;
};

// Webhook so'rovlari haqiqatan Telegram'dan kelganini tekshirish uchun maxfiy belgi
async function webhookSecret(): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('mahallo-webhook:' + TOKEN));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

async function tg(method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return await r.json();
}

// Ochiq RPC (faqat o'qish)
async function rpc<T>(fn: string, args: unknown): Promise<T | null> {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: ANON_KEY,
      ...(ANON_KEY.startsWith('sb_') ? {} : { Authorization: `Bearer ${ANON_KEY}` }),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!r.ok) return null;
  return await r.json() as T;
}

// Guruhlar jadvali (service role)
async function groups(method: string, query = '', body?: unknown) {
  if (!SERVICE_KEY) return null;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/bot_groups${query}`, {
    method,
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) { console.error('bot_groups', r.status, await r.text()); return null; }
  return await r.json();
}

// Service role orqali istalgan jadval (do'kondorlar, do'konlar)
async function db(table: string, method: string, query = '', body?: unknown) {
  if (!SERVICE_KEY) return null;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${table}${query}`, {
    method,
    headers: {
      apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) { console.error(table, r.status, await r.text()); return null; }
  return await r.json();
}

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
const enc = encodeURIComponent;
const distText = (m: number) => m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
const shopTitle = (s: Shop) => s.name ?? CAT_LABEL[s.category] ?? "Do'kon";
const shareUrl = (link: string, text: string) => `https://t.me/share/url?url=${enc(link)}&text=${enc(text)}`;

const mapButton = (text = '🗺 Xaritani ochish', url = SITE) => ({ text, web_app: { url } });

const BOT_SHARE_TEXT = "Mahallo — yaqin atrofdagi do'konlar xaritada: hozir ochiq yoki yopiq. Sinab ko'ring 👇";
const welcomeKeyboard = {
  inline_keyboard: [
    [mapButton()],
    [{ text: "📤 Do'stlarga ulashish", url: shareUrl(`https://t.me/${BOT}`, BOT_SHARE_TEXT) }],
    [{ text: "🏘 Mahalla guruhiga qo'shish", url: `https://t.me/${BOT}?startgroup=mahalla` }],
  ],
};

const WRITE_ADDRESS = '✍️ Manzilni yozaman';
const locationKeyboard = {
  keyboard: [[{ text: "📍 Yaqin do'konlarni ko'rsat", request_location: true }], [{ text: WRITE_ADDRESS }]],
  resize_keyboard: true,
  is_persistent: false,
};

const WELCOME = (name: string) =>
  `Assalomu alaykum${name ? ', ' + esc(name) : ''}! 👋\n\n` +
  `<b>Mahallo</b> — Toshkentda yaqin atrofdagi do'konlarni topish xizmati.\n\n` +
  `🗺 Xaritada do'konlarni ko'ring\n` +
  `🟢 Hozir ochiq yoki yopiqligini biling\n` +
  `✋ "Ochiq/Yopiq" deb belgilab, boshqalarga yordam bering\n` +
  `➕ Xaritada yo'q do'konni qo'shing\n\n` +
  `Boshlash uchun pastdagi tugmani bosing.`;

const HELP =
  `<b>Qanday foydalaniladi?</b>\n\n` +
  `1. "🗺 Xaritani ochish" tugmasini bosing.\n` +
  `2. Joylashuvga ruxsat bering — xarita atrofingizni ko'rsatadi.\n` +
  `3. Yuqoridagi tugmalar bilan turini tanlang: 🛒 oziq-ovqat, 💊 dorixona va h.k.\n` +
  `4. "Ochiqlar" tugmasi — faqat hozir ochiq do'konlar.\n` +
  `5. Do'konni bosing — ish vaqti, telefon, yo'l ko'rsatish, ulashish.\n\n` +
  `📍 Shu chatga joylashuvingizni yuboring yoki manzilni yozing (masalan: Yunusobod 4) — eng yaqin do'konlarni yozib beraman.\n` +
  `🏘 Meni mahalla guruhiga qo'shsangiz, har dushanba mahallangiz bo'yicha qisqa hisobot yuboraman.\n\n` +
  `Buyruqlar: /xarita · /yaqin · /yordam`;

// ---------- Shaxsiy chat ----------
async function sendShopCard(chat: number, id: number) {
  const rows = await rpc<Shop[]>('get_shop', { p_id: id });
  const s = rows?.[0];
  if (!s) {
    await tg('sendMessage', {
      chat_id: chat, text: "Bu do'kon topilmadi yoki xaritadan olingan 😕",
      reply_markup: { inline_keyboard: [[mapButton()]] },
    });
    return;
  }
  const st = s.reported_open === true ? '🟢 Hozir ochiq (foydalanuvchilar belgisi)\n'
    : s.reported_open === false ? '🔴 Hozir yopiq (foydalanuvchilar belgisi)\n' : '';
  const link = `https://t.me/${BOT}?start=shop_${s.id}`;
  const text =
    `${CAT_ICON[s.category] ?? '🏪'} <b>${esc(shopTitle(s))}</b>\n` +
    (s.name ? `${esc(CAT_LABEL[s.category] ?? '')}\n` : '') + `\n` + st +
    (s.opening_hours ? `🕒 ${esc(prettyHours(s.opening_hours))}\n` : `🕒 Ish vaqti noma'lum — bilsangiz, xaritada belgilang\n`) +
    (s.address ? `📍 ${esc(s.address)}\n` : '') +
    (s.phone ? `📞 ${esc(s.phone)}\n` : '');
  await tg('sendMessage', {
    chat_id: chat, parse_mode: 'HTML', text,
    reply_markup: {
      inline_keyboard: [
        [mapButton("🗺 Xaritada ko'rish", `${SITE}?shop=${s.id}`)],
        [{ text: '🧭 Yo\'l (Yandex)', url: `https://yandex.uz/maps/?rtext=~${s.lat},${s.lng}&rtt=pd` },
         { text: '📤 Ulashish', url: shareUrl(link, `🏪 ${shopTitle(s)} — Mahallo'da ko'ring`) }],
        [{ text: "🏪 Bu mening do'konim", url: `https://t.me/${BOT}?start=claim_${s.id}` }],
      ],
    },
  });
}

// Manzilni koordinataga aylantirish (OpenStreetMap Nominatim; faqat Toshkent hududi)
// Manzil: avval o'zimizning bazadan (mahalla, kvartal, metro, ko'cha), topilmasa Nominatim
const KIND_UZ: Record<string, string> = { mahalla: '', metro: ' (metro)', kocha: " (ko'cha)", joy: '' };
async function geocode(q: string): Promise<{ lat: number; lng: number; name: string } | null> {
  const own = await rpc<{ name: string; kind: string; lat: number; lng: number }[]>('search_places', { p_q: q, p_limit: 6 }) ?? [];
  // So'rovda "metro" yoki "bozor" bo'lsa, shu turdagi joyni afzal ko'ramiz
  const want = /metro|метро/i.test(q) ? 'metro' : /bozor|рынок|базар/i.test(q) ? 'joy' : /kv|mavze|massiv|квартал/i.test(q) ? 'mahalla' : '';
  const best = (want && own.find((p) => p.kind === want)) || own[0];
  if (best) return { lat: best.lat, lng: best.lng, name: best.name + (KIND_UZ[best.kind] ?? '') };
  return await nominatim(q);
}

async function nominatim(q: string): Promise<{ lat: number; lng: number; name: string } | null> {
  const u = new URL('https://nominatim.openstreetmap.org/search');
  u.searchParams.set('q', q);
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('limit', '1');
  u.searchParams.set('countrycodes', 'uz');
  u.searchParams.set('viewbox', '69.05,41.45,69.50,41.15');
  u.searchParams.set('bounded', '1');
  u.searchParams.set('accept-language', 'uz');
  try {
    const r = await fetch(u, { headers: { 'User-Agent': `Mahallo/1.0 (${SITE})` } });
    if (!r.ok) return null;
    const j = await r.json();
    if (!j?.[0]) return null;
    const name = String(j[0].display_name ?? q).split(',').slice(0, 2).join(',').trim();
    return { lat: +j[0].lat, lng: +j[0].lon, name };
  } catch {
    return null;
  }
}

async function sendNearby(chat: number, lat: number, lng: number, label?: string) {
  const rows = await rpc<Shop[]>('nearby_shops', { p_lat: lat, p_lng: lng, p_radius_m: 1500, p_limit: 40 }) ?? [];
  const here = `${SITE}?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}`;
  const where = label ? `📍 <b>${esc(label)}</b> atrofida` : '📍 Atrofingizda';
  if (!rows.length) {
    await tg('sendMessage', {
      chat_id: chat, parse_mode: 'HTML',
      text: `${where} 1.5 km ichida do'kon topilmadi 😕\nXaritada boshqa joylarni ko'rishingiz mumkin.`,
      reply_markup: { inline_keyboard: [[mapButton('🗺 Xaritani ochish', here)]] },
    });
    return;
  }
  const named = rows.filter((r) => r.name).slice(0, 5);
  const list = (named.length >= 3 ? named : rows.slice(0, 5)).map((r, i) => {
    const st = r.reported_open === true ? ' 🟢' : r.reported_open === false ? ' 🔴' : '';
    return `${i + 1}. ${CAT_ICON[r.category] ?? '🏪'} <b>${esc(shopTitle(r))}</b> — ${distText(r.distance_m)}${st}`;
  }).join('\n');
  await tg('sendMessage', {
    chat_id: chat, parse_mode: 'HTML',
    text: `${where} <b>eng yaqin do'konlar</b> (${rows.length}${rows.length >= 40 ? '+' : ''} ta):\n\n${list}\n\nHammasini xaritada ko'ring 👇`,
    reply_markup: { inline_keyboard: [[mapButton("🗺 Xaritada ko'rish", here)]] },
  });
}

// ---------- Do'kondor paneli ----------
const HOUR_PRESETS = ['Mo-Su 08:00-22:00', 'Mo-Su 09:00-21:00', 'Mo-Su 07:00-23:00', 'Mo-Sa 09:00-18:00', '24/7'];
const hourLabel = (h: string) => h === '24/7' ? '24 soat' : h.replace('Mo-Su ', '').replace('Mo-Sa ', 'Du–Sh ').replace('-', '–');
const prettyHours = (h?: string | null) => !h ? "ko'rsatilmagan"
  : h === '24/7' ? '24 soat, har kuni'
  : h.replace(/^Mo-Su /, 'Har kuni ').replace(/^Mo-Sa /, 'Du–Sh ').replace(/(\d)-(\d)/g, '$1–$2');
const last9 = (p?: string | null) => (p ?? '').replace(/\D/g, '').slice(-9);
const tgName = (u: any) => [u?.first_name, u?.last_name].filter(Boolean).join(' ') + (u?.username ? ` (@${u.username})` : '');

async function isOwner(userId: number, shopId: number) {
  const rows = await db('shop_owners', 'GET', `?shop_id=eq.${shopId}&tg_user_id=eq.${userId}&status=eq.approved&select=id`);
  return !!rows?.length;
}

async function startClaim(chat: number, from: any, shopId: number) {
  const s = (await rpc<Shop[]>('get_shop', { p_id: shopId }))?.[0];
  if (!s) {
    await tg('sendMessage', { chat_id: chat, text: "Bu do'kon topilmadi 😕" });
    return;
  }
  if (await isOwner(from.id, shopId)) {
    await tg('sendMessage', { chat_id: chat, text: `Siz allaqachon "${shopTitle(s)}" do'konining egasisiz ✅\nBoshqarish: /panel` });
    return;
  }
  const saved = await db('shop_owners', 'POST', '?on_conflict=shop_id,tg_user_id',
    { shop_id: shopId, tg_user_id: from.id, tg_name: tgName(from), status: 'started', created_at: new Date().toISOString() });
  if (!saved) {
    await tg('sendMessage', { chat_id: chat, text: "Kechirasiz, hozir so'rovni saqlab bo'lmadi. Keyinroq urinib ko'ring." });
    return;
  }
  await tg('sendMessage', {
    chat_id: chat, parse_mode: 'HTML',
    text: `🏪 <b>${esc(shopTitle(s))}</b> — bu sizning do'koningizmi?\n\n` +
      `Tasdiqlash uchun pastdagi tugma orqali <b>telefon raqamingizni</b> ulashing.\n` +
      `• Raqam do'konning telefoniga mos kelsa — darhol tasdiqlanadi.\n` +
      `• Mos kelmasa — so'rovingizni admin ko'rib chiqadi.\n\n` +
      `Tasdiqlangach, do'koningiz holatini, ish vaqtini va e'lonlarini o'zingiz boshqarasiz.`,
    reply_markup: {
      keyboard: [[{ text: '📱 Telefon raqamimni ulashish', request_contact: true }]],
      resize_keyboard: true, one_time_keyboard: true,
    },
  });
}

async function handleContact(m: any) {
  const chat = m.chat.id;
  if (m.contact.user_id && m.contact.user_id !== m.from.id) {
    await tg('sendMessage', { chat_id: chat, text: "Iltimos, o'zingizning raqamingizni tugma orqali ulashing." });
    return;
  }
  const rows = await db('shop_owners', 'GET', `?tg_user_id=eq.${m.from.id}&status=eq.started&order=created_at.desc&limit=1&select=*`);
  const claim = rows?.[0];
  if (!claim) {
    await tg('sendMessage', { chat_id: chat, text: "Avval xaritada do'koningizni ochib, \"🏪 Bu mening do'konim\" tugmasini bosing.", reply_markup: { remove_keyboard: true } });
    return;
  }
  const phone = '+' + String(m.contact.phone_number).replace(/\D/g, '');
  const s = (await rpc<Shop[]>('get_shop', { p_id: claim.shop_id }))?.[0];
  const match = !!s?.phone && last9(s.phone).length === 9 && last9(s.phone) === last9(phone);
  if (match) {
    await db('shop_owners', 'PATCH', `?id=eq.${claim.id}`, { phone, status: 'approved', decided_at: new Date().toISOString() });
    await db('shops', 'PATCH', `?id=eq.${claim.shop_id}`, { owner_verified: true });
    await tg('sendMessage', { chat_id: chat, text: '✅ Tasdiqlandi! Raqamingiz do\'kon telefoniga mos keldi.', reply_markup: { remove_keyboard: true } });
    await sendPanel(chat, claim.shop_id);
    return;
  }
  await db('shop_owners', 'PATCH', `?id=eq.${claim.id}`, { phone, status: 'pending' });
  await tg('sendMessage', {
    chat_id: chat, reply_markup: { remove_keyboard: true },
    text: "📨 So'rovingiz qabul qilindi. Admin tekshirgach, shu yerga xabar keladi (odatda 1 kun ichida).",
  });
  if (ADMIN_CHAT_ID) {
    await tg('sendMessage', {
      chat_id: ADMIN_CHAT_ID, parse_mode: 'HTML',
      text: `🏪 <b>Yangi do'kondor so'rovi</b>\n\nDo'kon: <b>${esc(s ? shopTitle(s) : '#' + claim.shop_id)}</b> (#${claim.shop_id})\n` +
        `Do'kon telefoni: ${esc(s?.phone ?? "yo'q")}\nEgasi: ${esc(tgName(m.from))}\nRaqami: ${esc(phone)}`,
      reply_markup: { inline_keyboard: [
        [{ text: '✅ Tasdiqlash', callback_data: `ap:${claim.id}` }, { text: '❌ Rad etish', callback_data: `rj:${claim.id}` }],
        [mapButton("🗺 Do'konni ko'rish", `${SITE}?shop=${claim.shop_id}`)],
      ] },
    });
  }
}

function panelText(s: any) {
  const st = s.owner_status === true ? '🟢 Hozir ochiq (siz belgilagansiz)'
    : s.owner_status === false ? '🔴 Hozir yopiq (siz belgilagansiz)' : '⚪️ Holat belgilanmagan';
  return `🏪 <b>${esc(shopTitle(s))}</b> — boshqaruv paneli\n\n` +
    `${st}\n` +
    `🕒 Ish vaqti: ${esc(prettyHours(s.opening_hours))}\n` +
    `📞 Telefon: ${esc(s.phone ?? "ko'rsatilmagan")}\n` +
    `📢 E'lon: ${s.owner_note ? esc(s.owner_note) : "yo'q"}\n\n` +
    `<i>Holat 12 soat, e'lon 3 kun ko'rinadi.</i>`;
}

function panelKeyboard(id: number) {
  return { inline_keyboard: [
    [{ text: '🟢 Hozir ochiq', callback_data: `st1:${id}` }, { text: '🔴 Hozir yopiq', callback_data: `st0:${id}` }],
    [{ text: '🕒 Ish vaqti', callback_data: `hr:${id}` }, { text: '📞 Telefon', callback_data: `ph:${id}` }],
    [{ text: "📢 E'lon yozish", callback_data: `nt:${id}` }, { text: "🗑 E'lonni o'chirish", callback_data: `nx:${id}` }],
    [mapButton("🗺 Xaritada ko'rish", `${SITE}?shop=${id}`)],
  ] };
}

async function sendPanel(chat: number, shopId: number, editMessageId?: number) {
  const s = (await rpc<any[]>('get_shop', { p_id: shopId }))?.[0];
  if (!s) return;
  const payload = { chat_id: chat, parse_mode: 'HTML', text: panelText(s), reply_markup: panelKeyboard(shopId) };
  if (editMessageId) await tg('editMessageText', { ...payload, message_id: editMessageId });
  else await tg('sendMessage', payload);
}

async function handlePanelCommand(chat: number, userId: number) {
  const rows = await db('shop_owners', 'GET', `?tg_user_id=eq.${userId}&status=eq.approved&select=shop_id&limit=20`) ?? [];
  if (!rows.length) {
    const pend = await db('shop_owners', 'GET', `?tg_user_id=eq.${userId}&status=eq.pending&select=id&limit=1`);
    await tg('sendMessage', {
      chat_id: chat,
      text: pend?.length
        ? "So'rovingiz hali ko'rib chiqilmoqda ⏳"
        : "Sizda tasdiqlangan do'kon yo'q.\n\nXaritada do'koningizni oching va \"🏪 Bu mening do'konim\" tugmasini bosing.",
      reply_markup: { inline_keyboard: [[mapButton()]] },
    });
    return;
  }
  if (rows.length === 1) return await sendPanel(chat, rows[0].shop_id);
  const shops = await Promise.all(rows.map(async (r: any) => (await rpc<any[]>('get_shop', { p_id: r.shop_id }))?.[0]));
  await tg('sendMessage', {
    chat_id: chat, text: "Qaysi do'konni boshqarasiz?",
    reply_markup: { inline_keyboard: shops.filter(Boolean).map((s: any) => [{ text: shopTitle(s), callback_data: `pn:${s.id}` }]) },
  });
}

const forceReply = (chat: number, text: string) =>
  tg('sendMessage', { chat_id: chat, text, reply_markup: { force_reply: true, input_field_placeholder: 'Shu yerga yozing…' } });

async function handleCallback(q: any) {
  const data: string = q.data ?? '';
  const chat = q.message?.chat?.id;
  const msgId = q.message?.message_id;
  const [cmd, a, b] = data.split(':');
  const id = Number(a);
  const answer = (text = '') => tg('answerCallbackQuery', { callback_query_id: q.id, text });

  // Admin qarori
  if (cmd === 'ap' || cmd === 'rj') {
    if (!ADMIN_CHAT_ID || q.from.id !== ADMIN_CHAT_ID) return await answer('Faqat admin uchun');
    const rows = await db('shop_owners', 'PATCH', `?id=eq.${id}`, { status: cmd === 'ap' ? 'approved' : 'rejected', decided_at: new Date().toISOString() });
    const claim = rows?.[0];
    if (!claim) return await answer("So'rov topilmadi");
    if (cmd === 'ap') {
      await db('shops', 'PATCH', `?id=eq.${claim.shop_id}`, { owner_verified: true });
      await tg('sendMessage', { chat_id: claim.tg_user_id, text: "✅ So'rovingiz tasdiqlandi! Endi do'koningizni boshqarishingiz mumkin 👇" });
      await sendPanel(claim.tg_user_id, claim.shop_id);
    } else {
      await tg('sendMessage', { chat_id: claim.tg_user_id, text: "Afsuski, so'rovingiz tasdiqlanmadi. Savollar bo'lsa, shu yerga yozing." });
    }
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: msgId, reply_markup: { inline_keyboard: [] } });
    return await answer(cmd === 'ap' ? 'Tasdiqlandi ✅' : 'Rad etildi');
  }

  if (!id || !(await isOwner(q.from.id, id))) return await answer("Bu do'kon sizga tegishli emas");

  if (cmd === 'pn') { await sendPanel(chat, id); return await answer(); }
  if (cmd === 'st1' || cmd === 'st0') {
    await db('shops', 'PATCH', `?id=eq.${id}`, { owner_status: cmd === 'st1', owner_status_at: new Date().toISOString() });
    await sendPanel(chat, id, msgId);
    return await answer(cmd === 'st1' ? '🟢 Ochiq deb belgilandi' : '🔴 Yopiq deb belgilandi');
  }
  if (cmd === 'hr') {
    await tg('sendMessage', {
      chat_id: chat, text: '🕒 Ish vaqtini tanlang:',
      reply_markup: { inline_keyboard: [
        ...HOUR_PRESETS.map((h, i) => [{ text: hourLabel(h), callback_data: `hp:${id}:${i}` }]),
        [{ text: '✏️ Boshqa vaqt', callback_data: `hx:${id}` }],
      ] },
    });
    return await answer();
  }
  if (cmd === 'hp') {
    const h = HOUR_PRESETS[Number(b)];
    if (!h) return await answer();
    await db('shops', 'PATCH', `?id=eq.${id}`, { opening_hours: h, last_confirmed_at: new Date().toISOString() });
    await tg('deleteMessage', { chat_id: chat, message_id: msgId });
    await sendPanel(chat, id);
    return await answer('🕒 Ish vaqti saqlandi');
  }
  if (cmd === 'hx') { await forceReply(chat, `🕒 Ish vaqtini yozing, masalan: 08:00-22:00 [#hr:${id}]`); return await answer(); }
  if (cmd === 'ph') { await forceReply(chat, `📞 Do'kon telefon raqamini yozing [#ph:${id}]`); return await answer(); }
  if (cmd === 'nt') {
    await forceReply(chat, `📢 E'lon matnini yozing (200 belgigacha), masalan: "Bugun yangi non keldi" yoki "21:00 dan keyin 30% chegirma". U 3 kun ko'rinadi. [#nt:${id}]`);
    return await answer();
  }
  if (cmd === 'nx') {
    await db('shops', 'PATCH', `?id=eq.${id}`, { owner_note: null, owner_note_until: null });
    await sendPanel(chat, id, msgId);
    return await answer("E'lon o'chirildi");
  }
  return await answer();
}

// Force-reply javoblari: [#hr:123] / [#ph:123] / [#nt:123]
async function handleOwnerReply(m: any): Promise<boolean> {
  const mark = /\[#(hr|ph|nt):(\d+)\]/.exec(m.reply_to_message?.text ?? '');
  if (!mark || m.reply_to_message?.from?.username !== BOT) return false;
  const chat = m.chat.id;
  const [, kind, sid] = mark;
  const id = Number(sid);
  const text: string = (m.text ?? '').trim();
  if (!(await isOwner(m.from.id, id))) {
    await tg('sendMessage', { chat_id: chat, text: "Bu do'kon sizga tegishli emas." });
    return true;
  }
  if (kind === 'hr') {
    const t = /^(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})$/.exec(text);
    if (!t && !/^24\s*(\/\s*7|soat)$/i.test(text)) {
      await forceReply(chat, `Tushunmadim 🙂 Masalan shunday yozing: 08:00-22:00 [#hr:${id}]`);
      return true;
    }
    const h = t ? `Mo-Su ${t[1].padStart(2, '0')}:${t[2]}-${t[3].padStart(2, '0')}:${t[4]}` : '24/7';
    await db('shops', 'PATCH', `?id=eq.${id}`, { opening_hours: h, last_confirmed_at: new Date().toISOString() });
  } else if (kind === 'ph') {
    let p = text.replace(/[^\d+]/g, '');
    if (/^\d{9}$/.test(p)) p = '+998' + p;
    if (!/^\+?\d{7,15}$/.test(p)) {
      await forceReply(chat, `Raqam noto'g'ri ko'rinadi. Masalan: +998 90 123 45 67 [#ph:${id}]`);
      return true;
    }
    await db('shops', 'PATCH', `?id=eq.${id}`, { phone: p, last_confirmed_at: new Date().toISOString() });
  } else if (kind === 'nt') {
    if (text.length < 3 || text.length > 200 || /(https?:\/\/|www\.|t\.me\/)/i.test(text)) {
      await forceReply(chat, `E'lon 3-200 belgi bo'lsin va havolasiz [#nt:${id}]`);
      return true;
    }
    await db('shops', 'PATCH', `?id=eq.${id}`, { owner_note: text, owner_note_until: new Date(Date.now() + 3 * 86400e3).toISOString() });
  }
  await tg('sendMessage', { chat_id: chat, text: '✅ Saqlandi!' });
  await sendPanel(chat, id);
  return true;
}

async function handlePrivate(m: any) {
  const chat = m.chat.id;
  const text: string = (m.text ?? '').trim();
  const first = m.from?.first_name ?? '';

  if (m.contact) return await handleContact(m);
  if (m.reply_to_message && await handleOwnerReply(m)) return;
  if (m.location) return await sendNearby(chat, m.location.latitude, m.location.longitude);
  if (/^\/panel\b/.test(text)) return await handlePanelCommand(chat, m.from.id);
  if (text === WRITE_ADDRESS || /^\/manzil\b/.test(text)) {
    await tg('sendMessage', {
      chat_id: chat,
      text: "✍️ Manzilni yozing — o'sha joy atrofidagi do'konlarni ko'rsataman.\n\nMasalan: Chilonzor 9 kvartal, Yunusobod 4, Chorsu bozori, Olmazor metro",
      reply_markup: { force_reply: true, input_field_placeholder: 'Masalan: Chilonzor 9 kvartal' },
    });
    return;
  }
  if (/^\/id\b/.test(text)) {
    await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: `Sizning Telegram ID: <code>${m.from.id}</code>` });
    return;
  }

  const start = /^\/start(?:\s+(\S+))?/.exec(text);
  if (start) {
    const param = start[1] ?? '';
    const shop = /^shop_(\d+)$/.exec(param);
    if (shop) return await sendShopCard(chat, +shop[1]);
    const claim = /^claim_(\d+)$/.exec(param);
    if (claim) return await startClaim(chat, m.from, +claim[1]);
    await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: WELCOME(first), reply_markup: welcomeKeyboard });
    await tg('sendMessage', {
      chat_id: chat,
      text: "Yoki joylashuvingizni yuboring yoki manzilni yozing (masalan: Chilonzor 9 kvartal) — eng yaqin do'konlarni shu yerda yozib beraman 👇",
      reply_markup: locationKeyboard,
    });
    return;
  }
  if (/^\/(yordam|help)\b/.test(text)) {
    await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: HELP, reply_markup: welcomeKeyboard });
    return;
  }
  if (/^\/yaqin\b/.test(text)) {
    await tg('sendMessage', {
      chat_id: chat, reply_markup: locationKeyboard,
      text: "Pastdagi tugma orqali joylashuvingizni yuboring 👇\n\nJoylashuv (GPS) o'chiq bo'lsa, <b>✍️ Manzilni yozaman</b> tugmasini bosing yoki manzilni shu yerga yozing, masalan: <i>Chilonzor 9 kvartal</i>, <i>Yunusobod 4</i>.",
      parse_mode: 'HTML',
    });
    return;
  }
  // /xarita va boshqa har qanday xabar
  // Oddiy matn - manzil sifatida qidiramiz
  if (text && !text.startsWith('/') && text.length >= 3 && text.length <= 120) {
    await tg('sendChatAction', { chat_id: chat, action: 'find_location' });
    const place = await geocode(text);
    if (place) return await sendNearby(chat, place.lat, place.lng, place.name);
    await tg('sendMessage', {
      chat_id: chat, parse_mode: 'HTML',
      text: `"${esc(text)}" manzili topilmadi 😕\n\nAniqroq yozib ko'ring, masalan: <i>Chilonzor 9 kvartal</i>, <i>Yunusobod 4</i>, <i>Olmazor metro</i>.\nYoki 📍 joylashuvingizni yuboring.`,
      reply_markup: { inline_keyboard: [[mapButton()]] },
    });
    return;
  }

  await tg('sendMessage', {
    chat_id: chat, parse_mode: 'HTML',
    text: "Do'konlarni ko'rish uchun xaritani oching 👇\nYordam: /yordam",
    reply_markup: { inline_keyboard: [[mapButton()]] },
  });
}

// ---------- Mahalla guruhlari ----------
const GROUP_HELLO =
  `Assalomu alaykum, qo'shnilar! 👋\n\n` +
  `Men <b>Mahallo</b> botiman — yaqin atrofdagi do'konlar xaritasi.\n` +
  `Har dushanba mahallangizdagi do'konlar haqida qisqa hisobot yuboraman.\n\n` +
  `📍 <b>Guruh admini</b>: mahalla markazini belgilash uchun <b>shu xabarga javob</b> tariqasida joylashuv yuboring ` +
  `(📎 → Joylashuv).`;

async function isAdmin(chatId: number, userId: number) {
  const r = await tg('getChatMember', { chat_id: chatId, user_id: userId });
  return ['creator', 'administrator'].includes(r?.result?.status);
}

async function sendDigest(g: { chat_id: number; lat: number; lng: number; radius_m: number }) {
  const st = (await rpc<any[]>('area_stats', { p_lat: g.lat, p_lng: g.lng, p_radius_m: g.radius_m }))?.[0];
  if (!st) return false;
  const lines = [
    `📊 <b>Mahallo · haftalik hisobot</b>`,
    `<i>Mahallangiz atrofida ${distText(g.radius_m)} ichida</i>`,
    ``,
    `🏪 Do'konlar: <b>${st.total}</b>`,
    st.new_7d ? `🆕 Bu hafta qo'shildi: <b>${st.new_7d}</b>` : null,
    st.edits_7d ? `✏️ Yangilangan ma'lumotlar: <b>${st.edits_7d}</b>` : null,
    st.reports_7d ? `🟢 "Ochiq/Yopiq" belgilari: <b>${st.reports_7d}</b>` : null,
    st.confirmed_30d ? `✅ So'nggi oyda tasdiqlangan: <b>${st.confirmed_30d}</b>` : null,
    ``,
    st.unknown_hours
      ? `🙏 <b>${st.unknown_hours}</b> ta do'konning ish vaqti hali noma'lum. Bilsangiz, xaritada bir bosishda belgilang — qo'shnilarga katta yordam!`
      : `👏 Barcha do'konlarning ish vaqti ma'lum. Rahmat, qo'shnilar!`,
  ].filter((x) => x !== null).join('\n');
  const r = await tg('sendMessage', {
    chat_id: g.chat_id, parse_mode: 'HTML', text: lines,
    reply_markup: {
      inline_keyboard: [[{ text: '🗺 Xaritani ochish', url: `${SITE}?lat=${g.lat.toFixed(5)}&lng=${g.lng.toFixed(5)}` }],
        [{ text: '🤖 Botni ochish', url: `https://t.me/${BOT}?start=group` }]],
    },
  });
  if (r?.error_code === 403 || r?.error_code === 400) {
    await groups('PATCH', `?chat_id=eq.${g.chat_id}`, { active: false });
  }
  return !!r?.ok;
}

async function handleGroup(m: any) {
  const chat = m.chat.id;
  const text: string = (m.text ?? '').trim();

  // Admin bot xabariga javoban joylashuv yubordi
  if (m.location && m.reply_to_message?.from?.username === BOT) {
    if (!(await isAdmin(chat, m.from.id))) {
      await tg('sendMessage', { chat_id: chat, reply_to_message_id: m.message_id, text: 'Joylashuvni faqat guruh admini belgilay oladi.' });
      return;
    }
    const g = { chat_id: chat, title: m.chat.title ?? null, lat: m.location.latitude, lng: m.location.longitude, active: true };
    const saved = await groups('POST', '?on_conflict=chat_id', g);
    if (!saved) {
      await tg('sendMessage', { chat_id: chat, text: "Kechirasiz, saqlab bo'lmadi. Birozdan keyin qayta urinib ko'ring." });
      return;
    }
    await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: '✅ Mahalla markazi saqlandi! Mana birinchi hisobot 👇' });
    await sendDigest({ ...g, radius_m: 1500 });
    await groups('PATCH', `?chat_id=eq.${chat}`, { last_digest_at: new Date().toISOString() });
    return;
  }

  // /hafta - hisobotni hozir ko'rsatish (ko'pi bilan soatiga bir marta)
  if (new RegExp(`^/(hafta|mahalla)(@${BOT})?\\b`, 'i').test(text)) {
    const rows = await groups('GET', `?chat_id=eq.${chat}&select=*`);
    const g = rows?.[0];
    if (!g?.lat) {
      await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: GROUP_HELLO });
      return;
    }
    if (g.last_digest_at && Date.now() - new Date(g.last_digest_at).getTime() < 3600e3) {
      await tg('sendMessage', { chat_id: chat, reply_to_message_id: m.message_id, text: 'Hisobot yaqinda yuborilgan. Bir soatdan keyin qayta so\'rang 🙂' });
      return;
    }
    await sendDigest(g);
    await groups('PATCH', `?chat_id=eq.${chat}`, { last_digest_at: new Date().toISOString() });
    return;
  }
  // Guruhda boshqa xabarlarga javob bermaymiz
}

async function handleMemberUpdate(u: any) {
  const chat = u.chat;
  if (!['group', 'supergroup'].includes(chat?.type)) return;
  const status = u.new_chat_member?.status;
  if (['member', 'administrator'].includes(status) && !['member', 'administrator'].includes(u.old_chat_member?.status)) {
    await groups('POST', '?on_conflict=chat_id', { chat_id: chat.id, title: chat.title ?? null, active: true });
    await tg('sendMessage', { chat_id: chat.id, parse_mode: 'HTML', text: GROUP_HELLO });
  } else if (['left', 'kicked'].includes(status)) {
    await groups('PATCH', `?chat_id=eq.${chat.id}`, { active: false });
  }
}

// Haftalik hisobot: oxirgi hisobotdan 6 kun o'tgan faol guruhlarga
async function runDigests() {
  const cutoff = new Date(Date.now() - 6 * 86400e3).toISOString();
  const rows = await groups('GET',
    `?active=eq.true&lat=not.is.null&or=(last_digest_at.is.null,last_digest_at.lt.${cutoff})&select=*&limit=200`) ?? [];
  let sent = 0;
  for (const g of rows) {
    if (await sendDigest(g)) {
      sent++;
      await groups('PATCH', `?chat_id=eq.${g.chat_id}`, { last_digest_at: new Date().toISOString() });
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { groups: rows.length, sent, service_key: !!SERVICE_KEY };
}

async function setup() {
  const results: Record<string, unknown> = {};
  results.setWebhook = await tg('setWebhook', {
    url: FN_URL,
    secret_token: await webhookSecret(),
    allowed_updates: ['message', 'my_chat_member', 'callback_query'],
    drop_pending_updates: true,
  });
  results.setMyCommands = await tg('setMyCommands', {
    commands: [
      { command: 'xarita', description: "Do'konlar xaritasi" },
      { command: 'yaqin', description: "Eng yaqin do'konlar" },
      { command: 'yordam', description: 'Yordam' },
      { command: 'panel', description: "Do'kondor paneli" },
    ],
  });
  results.setGroupCommands = await tg('setMyCommands', {
    scope: { type: 'all_group_chats' },
    commands: [{ command: 'hafta', description: "Mahalla bo'yicha haftalik hisobot" }],
  });
  results.setMyShortDescription = await tg('setMyShortDescription', {
    short_description: "Toshkentda yaqin atrofdagi do'konlar: xaritada, hozir ochiq yoki yopiq.",
  });
  results.setMyDescription = await tg('setMyDescription', {
    description:
      "Mahallo — yaqin atrofdagi do'konlarni topish xizmati.\n\n" +
      "🗺 Xaritada do'konlar\n🟢 Hozir ochiq yoki yopiq\n➕ Yangi do'kon qo'shish\n🏘 Mahalla guruhlariga haftalik hisobot\n\n" +
      '"Start" tugmasini bosing!',
  });
  results.setChatMenuButton = await tg('setChatMenuButton', {
    menu_button: { type: 'web_app', text: 'Xarita', web_app: { url: SITE } },
  });
  return results;
}

Deno.serve(async (req) => {
  if (!TOKEN) return new Response('TELEGRAM_BOT_TOKEN topilmadi', { status: 500 });
  const url = new URL(req.url);

  if (req.method === 'GET' && url.searchParams.has('setup')) {
    const res = await setup();
    const ok = Object.values(res).every((r: any) => r?.ok);
    return new Response(
      (ok ? "✅ Tayyor! Bot sozlandi. Endi Telegram'da /start ni bosing.\n\n" : '⚠️ Xato bor:\n\n') +
        JSON.stringify(res, null, 2),
      { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
    );
  }

  // Holatni tekshirish (token ko'rsatilmaydi)
  if (req.method === 'GET' && url.searchParams.has('info')) {
    const info = await tg('getWebhookInfo', {});
    const r = info.result ?? {};
    return Response.json({
      webhook_url: r.url, pending: r.pending_update_count,
      allowed_updates: r.allowed_updates ?? null,
      last_error: r.last_error_message ?? null,
      last_error_at: r.last_error_date ? new Date(r.last_error_date * 1000).toISOString() : null,
      expected_url: FN_URL, service_key: !!SERVICE_KEY, version: 6, admin: !!ADMIN_CHAT_ID,
    });
  }

  // Haftalik hisobot (6 kunlik cheklov tufayli ko'p chaqirish xavfsiz)
  if (req.method === 'GET' && url.searchParams.has('digest')) {
    return Response.json(await runDigests());
  }

  if (req.method !== 'POST') return new Response('Mahallo bot', { status: 200 });
  if (req.headers.get('x-telegram-bot-api-secret-token') !== await webhookSecret()) {
    return new Response('forbidden', { status: 403 });
  }

  try {
    const update = await req.json();
    if (update.my_chat_member) await handleMemberUpdate(update.my_chat_member);
    if (update.callback_query) await handleCallback(update.callback_query);
    const m = update.message;
    if (m?.chat) {
      if (m.chat.type === 'private') await handlePrivate(m);
      else if (m.chat.type === 'group' || m.chat.type === 'supergroup') await handleGroup(m);
    }
  } catch (e) {
    console.error('update xatosi', e);
  }
  // Telegram qayta yubormasligi uchun har doim 200
  return new Response('ok');
});
