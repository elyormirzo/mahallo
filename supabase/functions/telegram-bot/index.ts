// Mahallo Telegram boti (@mahallouz_bot)
// Supabase Edge Function. Bot tokeni Supabase Secrets'dagi TELEGRAM_BOT_TOKEN'dan olinadi.
//
// Sozlash: funksiyani joylab, JWT tekshiruvini o'chiring va brauzerda bir marta oching:
//   https://<loyiha>.supabase.co/functions/v1/telegram-bot?setup=1

const TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
// Ochiq (publishable) kalit - faqat o'qish uchun, maxfiy emas
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || 'sb_publishable_bBeFicSZ0Tj7WRCZe_24Mg_e4MxSw-W';
const SITE = 'https://elyormirzo.github.io/mahallo/';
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

// Webhook so'rovlari haqiqatan Telegram'dan kelganini tekshirish uchun maxfiy belgi
// (tokenning xeshidan olinadi, alohida sozlash shart emas)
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

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));

const mapButton = (text = "🗺 Xaritani ochish") => ({
  inline_keyboard: [[{ text, web_app: { url: SITE } }]],
});

const locationKeyboard = {
  keyboard: [[{ text: "📍 Yaqin do'konlarni ko'rsat", request_location: true }]],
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
  `5. Do'konni bosing — ish vaqti, telefon, yo'l ko'rsatish.\n\n` +
  `📍 Shu chatga joylashuvingizni yuborsangiz, eng yaqin do'konlarni yozib beraman.\n\n` +
  `Buyruqlar: /xarita · /yaqin · /yordam`;

function distText(m: number) {
  return m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`;
}

async function nearby(lat: number, lng: number) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/nearby_shops`, {
    method: 'POST',
    headers: {
      apikey: ANON_KEY,
      ...(ANON_KEY.startsWith('sb_') ? {} : { Authorization: `Bearer ${ANON_KEY}` }),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ p_lat: lat, p_lng: lng, p_radius_m: 1500, p_limit: 40 }),
  });
  if (!r.ok) return [];
  return await r.json() as Array<{
    name: string | null; category: string; distance_m: number; reported_open: boolean | null;
    lat: number; lng: number;
  }>;
}

async function handleMessage(m: any) {
  const chat = m.chat.id;
  const text: string = (m.text ?? '').trim();
  const first = m.from?.first_name ?? '';

  if (m.location) {
    const rows = await nearby(m.location.latitude, m.location.longitude);
    if (!rows.length) {
      await tg('sendMessage', {
        chat_id: chat, parse_mode: 'HTML',
        text: "Atrofingizda 1.5 km ichida do'kon topilmadi 😕\nXaritada boshqa joylarni ko'rishingiz mumkin.",
        reply_markup: mapButton(),
      });
      return;
    }
    const named = rows.filter((r) => r.name).slice(0, 5);
    const list = (named.length >= 3 ? named : rows.slice(0, 5)).map((r, i) => {
      const st = r.reported_open === true ? ' 🟢' : r.reported_open === false ? ' 🔴' : '';
      return `${i + 1}. ${CAT_ICON[r.category] ?? '🏪'} <b>${esc(r.name ?? CAT_LABEL[r.category] ?? "Do'kon")}</b> — ${distText(r.distance_m)}${st}`;
    }).join('\n');
    await tg('sendMessage', {
      chat_id: chat, parse_mode: 'HTML',
      text: `📍 <b>Eng yaqin do'konlar</b> (atrofingizda ${rows.length}${rows.length >= 40 ? '+' : ''} ta):\n\n${list}\n\nHammasini xaritada ko'ring 👇`,
      reply_markup: mapButton("🗺 Xaritada ko'rish"),
    });
    return;
  }

  if (/^\/start\b/.test(text)) {
    await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: WELCOME(first), reply_markup: mapButton() });
    await tg('sendMessage', {
      chat_id: chat,
      text: "Yoki joylashuvingizni yuboring — eng yaqin do'konlarni shu yerda yozib beraman 👇",
      reply_markup: locationKeyboard,
    });
    return;
  }
  if (/^\/(yordam|help)\b/.test(text)) {
    await tg('sendMessage', { chat_id: chat, parse_mode: 'HTML', text: HELP, reply_markup: mapButton() });
    return;
  }
  if (/^\/yaqin\b/.test(text)) {
    await tg('sendMessage', {
      chat_id: chat, text: "Pastdagi tugma orqali joylashuvingizni yuboring 👇", reply_markup: locationKeyboard,
    });
    return;
  }
  // /xarita va boshqa har qanday xabar
  await tg('sendMessage', {
    chat_id: chat, parse_mode: 'HTML',
    text: "Do'konlarni ko'rish uchun xaritani oching 👇\nYordam: /yordam",
    reply_markup: mapButton(),
  });
}

async function setup() {
  const results: Record<string, unknown> = {};
  results.setWebhook = await tg('setWebhook', {
    url: FN_URL,
    secret_token: await webhookSecret(),
    allowed_updates: ['message'],
    drop_pending_updates: true,
  });
  results.setMyCommands = await tg('setMyCommands', {
    commands: [
      { command: 'xarita', description: "Do'konlar xaritasi" },
      { command: 'yaqin', description: "Eng yaqin do'konlar" },
      { command: 'yordam', description: 'Yordam' },
    ],
  });
  results.setMyShortDescription = await tg('setMyShortDescription', {
    short_description: "Toshkentda yaqin atrofdagi do'konlar: xaritada, hozir ochiq yoki yopiq.",
  });
  results.setMyDescription = await tg('setMyDescription', {
    description:
      "Mahallo — yaqin atrofdagi do'konlarni topish xizmati.\n\n" +
      "🗺 Xaritada do'konlar\n🟢 Hozir ochiq yoki yopiq\n➕ Yangi do'kon qo'shish\n\n" +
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
      last_error: r.last_error_message ?? null,
      last_error_at: r.last_error_date ? new Date(r.last_error_date * 1000).toISOString() : null,
      expected_url: FN_URL,
    });
  }

  if (req.method !== 'POST') return new Response('Mahallo bot', { status: 200 });
  if (req.headers.get('x-telegram-bot-api-secret-token') !== await webhookSecret()) {
    return new Response('forbidden', { status: 403 });
  }

  try {
    const update = await req.json();
    if (update.message?.chat) await handleMessage(update.message);
  } catch (e) {
    console.error('update xatosi', e);
  }
  // Telegram qayta yubormasligi uchun har doim 200
  return new Response('ok');
});
