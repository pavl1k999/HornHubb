/**
 * HORN HUB — сервер бота (Cloudflare Worker).
 *
 * Один общий бот. Покупатель пишет боту как в обычный чат и бронирует товар в магазине (Mini App).
 * Бот ничего не продаёт: ни оплаты, ни доставки в нём нет. Покупатель решает, платит (наличными) и показывает
 * документ (18+) при встрече с менеджером. В коде и базе бронь называется order.
 * Всё уходит в закрытую группу менеджеров его района: брони — карточками в теме «📋 Брони» с кнопками,
 * каждый покупатель — отдельная тема (появляется по «🙋 Беру» или когда покупатель сам напишет; новая бронь сама
 * тему не создаёт). По «🙋 Беру» бот сам предупреждает покупателя, что оплата при встрече и только наличными, просит
 * взять документ и спрашивает, во сколько он заберёт товар, а если тот молчит ANSWER_REMIND_MIN минут — напоминает.
 * «✅ Выдан» и «❌ Отмена» появляются только после «🙋 Беру»; об отмене бот сообщает покупателю.
 * Менеджер пишет в тему — бот отправляет покупателю от своего имени (имя менеджера покупатель не видит).
 * У покупателя переписка удаляется по «✅ Выдан» и «❌ Отмена» (без брони — через CLEAN_HOURS часов), у менеджеров
 * остаётся. Покупателю бот об этом не пишет.
 * Ветка «📢 СООБЩЕНИЕ ВСЕМ УЧАСТНИКАМ!» в каждой группе: что администратор туда напишет, бот копией отправляет всем,
 * кто пользуется ботом (под сообщением — отчёт и кнопка «🗑 Удалить у всех»).
 * Ветка «🆘 СЛУЖБА ПОДДЕРЖКИ» в каждой группе: обращения покупателей (кнопка «🆘 Служба поддержки» в боте, /support);
 * ответ — свайпом по сообщению покупателя. Туда же — о тех, кого не пустило в магазин или бота, с кнопкой «✅ Пустить».
 *
 * Настройки (Cloudflare → Worker → Settings → Variables):
 *   BOT_TOKEN   — токен бота (секрет; вставляет владелец, в код и GitHub не попадает)
 *   OWNER_IDS   — номера Telegram владельцев через запятую: подключают группы, видят всю статистику
 *   ALLOW_USERS — свои люди через запятую: номер аккаунта Telegram или ник без @. Бот пускает их с любым
 *                 языком Telegram и даже если они заблокированы в таблице (как OWNER_IDS / OWNER_USERNAMES в js/app.js)
 *   SHOP_URL    — адрес магазина (кнопка «Открыть магазин»)
 *   SHEET_HOOK  — ссылка на скрипт Google-таблицы (список подписчиков и блокировки), можно пусто
 *   DISTRICTS   — районы через запятую (по умолчанию Bemowo,Ożarów,Ursus)
 *   CLEAN_HOURS — через сколько часов тишины чистить чат покупателя (по умолчанию 24)
 *   REMIND_MIN  — через сколько минут напомнить о новой брони, которую никто не взял (по умолчанию 10)
 *   ANSWER_REMIND_MIN — через сколько минут после «Беру» напомнить молчащему покупателю (по умолчанию 60, 0 — не напоминать)
 * База — Cloudflare D1, привязка DB. Таблицы создаются сами.
 *
 * Telegram пускает в одну группу не больше 20 сообщений бота в минуту. Что не влезло — ждёт в очереди
 * (таблица outbox) и уходит по расписанию раз в минуту, ничего не теряется.
 * Пошаговая установка — README.md в этой папке.
 */

const DEFAULTS = {
  DISTRICTS: 'Bemowo,Ożarów,Ursus',
  ALLOWED_LANGS: 'uk,ru,en',
  CLEAN_HOURS: '24',
  REMIND_MIN: '10',
  ANSWER_REMIND_MIN: '60',
  TZ: 'Europe/Warsaw',
};
const HARD_DELETE_H = 44;   // старше — удаляем даже посреди разговора (Telegram даёт удалять только 48 часов)
const DEAD_H = 47.5;        // старше — удалить уже нельзя, просто забываем
const ORDER_GAP_MS = 15000; // не чаще одной брони в 15 секунд от одного человека
const ORDER_NO_BASE = 1000; // номера броней начинаются с 1001

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, username TEXT, name TEXT, lang TEXT, district TEXT,
  banned INTEGER DEFAULT 0, sheet_banned INTEGER DEFAULT 0, blocked INTEGER DEFAULT 0,
  first_seen INTEGER, last_seen INTEGER, last_activity INTEGER DEFAULT 0, sheet_at INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS groups (district TEXT PRIMARY KEY, chat_id INTEGER, orders_thread INTEGER, bcast_thread INTEGER);
CREATE TABLE IF NOT EXISTS topics (user_id INTEGER, district TEXT, thread_id INTEGER, PRIMARY KEY (user_id, district));
CREATE INDEX IF NOT EXISTS topics_thread ON topics (district, thread_id);
CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, district TEXT, items TEXT,
  total REAL, saved REAL, comment TEXT, status TEXT DEFAULT 'new', staff TEXT, created_at INTEGER, updated_at INTEGER,
  card_msg INTEGER, topic_msg INTEGER, reminded INTEGER DEFAULT 0, confirmed INTEGER DEFAULT 0,
  asked_at INTEGER, answered_at INTEGER, nudged_at INTEGER);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, district);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status, created_at);
CREATE TABLE IF NOT EXISTS order_items (order_id INTEGER, product_id INTEGER, brand TEXT, flavor TEXT, qty INTEGER, price REAL);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items (order_id);
CREATE TABLE IF NOT EXISTS msgs (user_id INTEGER, user_msg INTEGER, group_chat INTEGER, group_msg INTEGER, at INTEGER,
  PRIMARY KEY (user_id, user_msg));
CREATE INDEX IF NOT EXISTS msgs_group ON msgs (group_chat, group_msg);
CREATE INDEX IF NOT EXISTS msgs_at ON msgs (at);
CREATE TABLE IF NOT EXISTS pending (user_id INTEGER, message_id INTEGER, PRIMARY KEY (user_id, message_id));
CREATE TABLE IF NOT EXISTS support (group_chat INTEGER, group_msg INTEGER, user_id INTEGER, user_msg INTEGER, at INTEGER,
  PRIMARY KEY (group_chat, group_msg));
CREATE INDEX IF NOT EXISTS support_user ON support (user_id, user_msg);
CREATE INDEX IF NOT EXISTS support_at ON support (group_chat, at);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, method TEXT, payload TEXT,
  kind TEXT, ref TEXT, not_before INTEGER, tries INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS bcasts (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, album TEXT, msg_ids TEXT, staff TEXT,
  status TEXT DEFAULT 'send', total INTEGER DEFAULT 0, last_user INTEGER DEFAULT 0, sent INTEGER DEFAULT 0,
  failed INTEGER DEFAULT 0, deleted INTEGER DEFAULT 0, report_msg INTEGER, lease INTEGER, created_at INTEGER, updated_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS bcasts_album ON bcasts (chat_id, album);
CREATE TABLE IF NOT EXISTS bcast_msgs (bcast_id INTEGER, user_id INTEGER, msg_ids TEXT, PRIMARY KEY (bcast_id, user_id));
`;

/* ── Тексты для покупателя (на языке его Telegram) ─────────────────────── */
const T = {
  ru: {
    hello: '👋 Привет! Это <b>HORN HUB</b>.\n\n🛍 Выбрать и забронировать — кнопка ниже.\n🤝 Решаете и платите при встрече, только наличными. Возьмите документ — продаём только с 18 лет.\n💬 Вопрос менеджеру — просто напишите сюда.\n🆘 Жалоба или проблема — «Служба поддержки».',
    shop: '🛍 Открыть магазин',
    supportBtn: '🆘 Служба поддержки',
    support: '🆘 <b>Служба поддержки HORN HUB</b>\n\nНапишите, что случилось, — сообщение получит служба поддержки. Ответ придёт сюда, в этот чат.',
    supportClose: '✖️ Закрыть обращение',
    supportEnd: '✅ Обращение закрыто. Вопрос по брони — просто напишите сюда, ответит менеджер.',
    opened: '✅ Доступ открыт! Магазин — кнопка ниже.',
    pickDistrict: '📍 Выберите ваш район — сообщение получит менеджер этого района:',
    district: '📍 Район: <b>{d}</b>. Менеджер ответит здесь.',
    accepted: '✅ <b>Бронь №{n} принята!</b>',
    total: '💰 К оплате при встрече: <b>{t}</b>',
    after: 'Менеджер скоро напишет, куда и во сколько подойти.\n\nЭто бронь, а не покупка: решаете и платите при встрече, только наличными. Возьмите документ — продаём только с 18 лет.',
    taken: '👋 Здравствуйте! Менеджер взял в работу вашу бронь <b>№{n}</b>.\n\n⚠️ Оплата при встрече, только наличными. Возьмите документ: 18+.\n\nВ какое время вы хотите забрать товар?',
    nudge: '⏰ Ваша бронь <b>№{n}</b> ещё актуальна?\n\nЕсли да — напишите, пожалуйста, в какое время вы хотите забрать товар.\n⚠️ Оплата при встрече, только наличными. Возьмите документ: 18+.\n\nЕсли передумали — нажмите «❌ Отменить бронь».',
    cancelBtn: '❌ Отменить бронь',
    cancelled: '❌ Бронь <b>№{n}</b> отменена.\n\nЕсли она ещё нужна — оформите новую в магазине или напишите сюда.',
    reopened: '↩️ Бронь <b>№{n}</b> снова в работе.',
    closed: 'Эта бронь уже закрыта.',
    denied: '⛔ Доступ закрыт.',
    notReady: '⏳ Чат с менеджером этого района ещё не подключён. Попробуйте чуть позже.',
  },
  uk: {
    hello: '👋 Привіт! Це <b>HORN HUB</b>.\n\n🛍 Обрати й забронювати — кнопка нижче.\n🤝 Вирішуєте й платите при зустрічі, лише готівкою. Візьміть документ — продаємо лише з 18 років.\n💬 Питання менеджеру — просто напишіть сюди.\n🆘 Скарга чи проблема — «Служба підтримки».',
    shop: '🛍 Відкрити магазин',
    supportBtn: '🆘 Служба підтримки',
    support: '🆘 <b>Служба підтримки HORN HUB</b>\n\nНапишіть, що сталося, — повідомлення отримає служба підтримки. Відповідь прийде сюди, в цей чат.',
    supportClose: '✖️ Закрити звернення',
    supportEnd: '✅ Звернення закрито. Питання щодо бронювання — просто напишіть сюди, відповість менеджер.',
    opened: '✅ Доступ відкрито! Магазин — кнопка нижче.',
    pickDistrict: '📍 Оберіть ваш район — повідомлення отримає менеджер цього району:',
    district: '📍 Район: <b>{d}</b>. Менеджер відповість тут.',
    accepted: '✅ <b>Бронювання №{n} прийнято!</b>',
    total: '💰 До сплати при зустрічі: <b>{t}</b>',
    after: 'Менеджер скоро напише, куди й о котрій підійти.\n\nЦе бронювання, а не покупка: вирішуєте й платите при зустрічі, лише готівкою. Візьміть документ — продаємо лише з 18 років.',
    taken: '👋 Добрий день! Менеджер узяв у роботу ваше бронювання <b>№{n}</b>.\n\n⚠️ Оплата при зустрічі, лише готівкою. Візьміть документ: 18+.\n\nО котрій годині ви хочете забрати товар?',
    nudge: '⏰ Ваше бронювання <b>№{n}</b> ще актуальне?\n\nЯкщо так — напишіть, будь ласка, о котрій годині ви хочете забрати товар.\n⚠️ Оплата при зустрічі, лише готівкою. Візьміть документ: 18+.\n\nЯкщо передумали — натисніть «❌ Скасувати бронювання».',
    cancelBtn: '❌ Скасувати бронювання',
    cancelled: '❌ Бронювання <b>№{n}</b> скасовано.\n\nЯкщо воно ще потрібне — оформіть нове в магазині або напишіть сюди.',
    reopened: '↩️ Бронювання <b>№{n}</b> знову в роботі.',
    closed: 'Це бронювання вже закрито.',
    denied: '⛔ Доступ закрито.',
    notReady: '⏳ Чат з менеджером цього району ще не підключено. Спробуйте трохи пізніше.',
  },
  en: {
    hello: '👋 Hi! This is <b>HORN HUB</b>.\n\n🛍 Choose and reserve — button below.\n🤝 You decide and pay in person, cash only. Bring your ID — we sell to adults (18+) only.\n💬 Question for the manager — just write here.\n🆘 Complaint or problem — “Support”.',
    shop: '🛍 Open the shop',
    supportBtn: '🆘 Support',
    support: '🆘 <b>HORN HUB Support</b>\n\nTell us what happened — your message goes to our support team. The reply will come here, in this chat.',
    supportClose: '✖️ Close request',
    supportEnd: '✅ Request closed. Questions about a reservation — just write here, the manager will reply.',
    opened: '✅ Access granted! The shop — button below.',
    pickDistrict: '📍 Choose your district — the message goes to that district’s manager:',
    district: '📍 District: <b>{d}</b>. The manager will reply here.',
    accepted: '✅ <b>Reservation #{n} accepted!</b>',
    total: '💰 To pay in person: <b>{t}</b>',
    after: 'The manager will soon write where and when to come.\n\nThis is a reservation, not a purchase: you decide and pay in person, cash only. Bring your ID — we sell to adults (18+) only.',
    taken: '👋 Hello! A manager has taken your reservation <b>#{n}</b>.\n\n⚠️ You pay in person, cash only. Bring your ID: 18+.\n\nWhat time would you like to pick it up?',
    nudge: '⏰ Is your reservation <b>#{n}</b> still needed?\n\nIf so, please tell us what time you’d like to pick it up.\n⚠️ You pay in person, cash only. Bring your ID: 18+.\n\nIf you’ve changed your mind, tap “❌ Cancel reservation”.',
    cancelBtn: '❌ Cancel reservation',
    cancelled: '❌ Reservation <b>#{n}</b> has been cancelled.\n\nIf you still need it, make a new one in the shop or write here.',
    reopened: '↩️ Reservation <b>#{n}</b> is back in progress.',
    closed: 'This reservation is already closed.',
    denied: '⛔ Access denied.',
    notReady: '⏳ The chat with this district’s manager isn’t connected yet. Please try a bit later.',
  },
};

const STATUS = {
  new: { icon: '🆕', label: 'новая — никто не взял' },
  taken: { icon: '💬', label: 'в работе' },
  done: { icon: '✅', label: 'товар выдан' },
  cancelled: { icon: '❌', label: 'отменена' },
};

const ORDERS_TOPIC = '📋 Брони';

const CONTENT_KEYS = ['text', 'photo', 'video', 'voice', 'video_note', 'sticker', 'document', 'audio', 'animation',
  'location', 'venue', 'contact', 'dice', 'poll'];

/* ── Вход ──────────────────────────────────────────────────────────────── */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
    if (!env.BOT_TOKEN || !env.DB) return text('Бот не настроен: нужны секрет BOT_TOKEN и база D1 с привязкой DB.', 500);
    const C = await context(env, ctx);
    try {
      if (url.pathname === '/tg' && request.method === 'POST') {
        if (request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== await webhookSecret(C)) return text('forbidden', 403);
        const update = await request.json();
        await handleUpdate(C, update);
        return text('ok');
      }
      if (url.pathname === '/order' && request.method === 'POST') return cors(json(await apiOrder(C, await readJson(request))));
      if (url.pathname === '/hello' && request.method === 'POST') return cors(json(await apiHello(C, await readJson(request))));
      if (url.pathname === '/access' && request.method === 'POST') return cors(json(await apiAccess(C, await readJson(request))));
      if (url.pathname === '/subs' && request.method === 'POST') return json(await apiSubs(C, await request.text()));
      if (url.pathname === '/setup') return text(await setup(C, `${url.origin}/tg`));
      return text('HORN HUB bot: работает');
    } catch (e) {
      console.log('ошибка', e && e.stack || e);
      if (url.pathname === '/tg') return text('ok'); // иначе Telegram будет повторять одно и то же
      return cors(json({ ok: false, error: 'server' }, 500));
    }
  },

  async scheduled(event, env, ctx) {
    if (!env.BOT_TOKEN || !env.DB) return;
    const C = await context(env, ctx);
    await safe(() => purgeOrders(C));
    await safe(() => checkTopics(C));
    await safe(() => flushOutbox(C));
    await safe(() => watchWebhook(C));
    await safe(() => cleanChats(C));
    await safe(() => remindOrders(C));
    await safe(() => nudgeBuyers(C));
    await safe(() => refreshHelp(C));
    await safe(() => repairCards(C));
    await safe(() => bcastCron(C));
    await safe(() => supportCron(C));
    await safe(() => syncCommands(C));
  },
};

// Колонки, добавленные позже: в уже созданную таблицу CREATE TABLE IF NOT EXISTS их не добавит
const LATER_COLUMNS = {
  orders: ['asked_at INTEGER', 'answered_at INTEGER', 'nudged_at INTEGER'],
  groups: ['bcast_thread INTEGER', 'support_thread INTEGER'],
  users: ['allowed INTEGER DEFAULT 0', 'denied_at INTEGER DEFAULT 0', 'support_until INTEGER DEFAULT 0'],
};

async function migrate(db) {
  for (const [table, cols] of Object.entries(LATER_COLUMNS)) {
    const have = new Set((await db.prepare(`PRAGMA table_info(${table})`).all()).results.map((c) => c.name));
    for (const col of cols) {
      if (have.has(col.split(' ')[0])) continue;
      try { await db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; }
    }
  }
}

let schemaReady = false;
const memo = { staff: new Map(), botUser: null, secret: null, allow: new Set() };

async function context(env, ctx) {
  const cfg = {
    districts: (env.DISTRICTS || DEFAULTS.DISTRICTS).split(',').map((s) => s.trim()).filter(Boolean),
    langs: (env.ALLOWED_LANGS ?? DEFAULTS.ALLOWED_LANGS).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
    // Telegram даёт удалять сообщения не старше 48 ч — дольше 44 ч держать переписку нельзя
    cleanH: Math.min(HARD_DELETE_H, Math.max(1, Number(env.CLEAN_HOURS) || Number(DEFAULTS.CLEAN_HOURS))),
    remindMin: Number(env.REMIND_MIN || DEFAULTS.REMIND_MIN),
    answerMin: ((v) => (Number.isFinite(v) && v >= 0 ? v : 60))(Number(env.ANSWER_REMIND_MIN ?? DEFAULTS.ANSWER_REMIND_MIN)),
    owners: String(env.OWNER_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean),
    allow: String(env.ALLOW_USERS || '').split(',').map((s) => s.trim().replace(/^@/, '').toLowerCase()).filter(Boolean),
    shopUrl: env.SHOP_URL || '',
    tz: env.TZ || DEFAULTS.TZ,
  };
  const C = { env, ctx, db: env.DB, cfg, now: Date.now(), api: (env.TG_API || 'https://api.telegram.org').replace(/\/$/, '') };
  memo.allow = new Set(cfg.allow);
  if (!schemaReady) {
    await env.DB.exec(SCHEMA.replace(/\n(?!CREATE)/g, ' ').trim());
    await migrate(env.DB);
    schemaReady = true;
  }
  return C;
}

async function safe(fn) {
  try { await fn(); } catch (e) { console.log('ошибка', e && e.stack || e); }
}

/* ── Мелочи ────────────────────────────────────────────────────────────── */
const enc = new TextEncoder();
const text = (s, status = 200) => new Response(s, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
function cors(res) {
  res.headers.set('Access-Control-Allow-Origin', '*');
  res.headers.set('Access-Control-Allow-Headers', 'content-type');
  res.headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  return res;
}
async function readJson(request) {
  try { return JSON.parse(await request.text()); } catch { return {}; }
}
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fill = (s, v) => s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const orderNo = (id) => id + ORDER_NO_BASE;
const money = (n) => `${Math.round(Number(n) * 100) / 100} zł`;

function langOf(code) {
  const l = String(code || '').toLowerCase();
  if (l.startsWith('uk')) return 'uk';
  if (l.startsWith('en')) return 'en';
  return 'ru';
}
function langBlocked(C, code) {
  const l = String(code || '').toLowerCase();
  if (!l || !C.cfg.langs.length) return false;
  return !C.cfg.langs.some((a) => l === a || l.startsWith(`${a}-`));
}
// Свои люди: владелец пустил кнопкой «✅ Пустить» (users.allowed) или они в ALLOW_USERS (номер или ник).
// Пускаем с любым языком Telegram и даже если заблокированы в таблице. u — запись из базы (users).
const isAllowed = (u) => Boolean(u && (u.allowed
  || memo.allow.has(String(u.id)) || (u.username && memo.allow.has(String(u.username).toLowerCase()))));
const isBanned = (u) => Boolean(u && (u.banned || (u.sheet_banned && !isAllowed(u))));
const shopButton = (C, L) => (C.cfg.shopUrl ? { inline_keyboard: [[{ text: L.shop, web_app: { url: C.cfg.shopUrl } }]] } : undefined);
// Под приветствием: магазин и служба поддержки
const helloButtons = (C, L) => ({ inline_keyboard: [...(shopButton(C, L) || { inline_keyboard: [] }).inline_keyboard,
  [{ text: L.supportBtn, callback_data: 's' }]] });
// Любое сообщение бота покупателю о брони: ответ покупателя должен уйти менеджеру, а не в поддержку
const touchOrder = (C, userId) => run(C, 'UPDATE users SET last_activity = ?, support_until = 0 WHERE id = ?', C.now, userId);
const userLabel = (u) => (u.username ? `@${u.username}` : `${u.name || 'Без имени'} (без ника)`);

let timeFmt = null;
function hhmm(C, ms) {
  timeFmt ||= new Intl.DateTimeFormat('ru-RU', { timeZone: C.cfg.tz, hour: '2-digit', minute: '2-digit' });
  return timeFmt.format(new Date(ms));
}
let dateFmt = null;
function dateTime(C, ms) {
  dateFmt ||= new Intl.DateTimeFormat('ru-RU', { timeZone: C.cfg.tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return dateFmt.format(new Date(ms));
}

function districtOf(C, name) {
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase().trim();
  return C.cfg.districts.find((d) => norm(d) === norm(name)) || null;
}

/* ── Telegram ──────────────────────────────────────────────────────────── */
async function tg(C, method, payload, maxWait = 5) {
  bump(C); // у бесплатного Cloudflare не больше 50 запросов за запуск — рассылка следит за этим
  let data;
  try {
    const res = await fetch(`${C.api}/bot${C.env.BOT_TOKEN}/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload || {}),
    });
    data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  } catch (e) {
    data = { ok: false, description: String(e) };
  }
  const wait = data.parameters && data.parameters.retry_after;
  if (!data.ok && wait && maxWait && wait <= maxWait) { await sleep(wait * 1000 + 200); return tg(C, method, payload, 0); }
  if (!data.ok) console.log(`Telegram ${method}: ${data.description}`);
  return data;
}

async function tgFile(C, method, fields, file) {
  bump(C);
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v != null) form.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  form.append(file.field, new Blob([file.content], { type: file.type }), file.name);
  const res = await fetch(`${C.api}/bot${C.env.BOT_TOKEN}/${method}`, { method: 'POST', body: form });
  return res.json().catch(() => ({ ok: false }));
}

async function botUser(C) {
  if (memo.botUser) return memo.botUser;
  const r = await tg(C, 'getMe');
  if (r.ok) memo.botUser = r.result;
  return memo.botUser || {};
}

// Секрет вебхука выводится из токена: Telegram присылает его в заголовке, чужие запросы отсекаются
async function webhookSecret(C) {
  if (memo.secret) return memo.secret;
  const d = await crypto.subtle.digest('SHA-256', enc.encode(`hornhub-webhook:${C.env.BOT_TOKEN}`));
  memo.secret = hex(new Uint8Array(d)).slice(0, 48);
  return memo.secret;
}

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey('raw', typeof key === 'string' ? enc.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, typeof msg === 'string' ? enc.encode(msg) : msg));
}

function sameText(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Подпись Telegram у данных Mini App: только настоящий покупатель из Telegram
async function verifyInitData(C, initData) {
  if (!initData || typeof initData !== 'string') return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = await hmac('WebAppData', C.env.BOT_TOKEN);
  if (!sameText(hex(await hmac(secret, check)), hash)) return null;
  const at = Number(p.get('auth_date')) * 1000;
  if (!at || C.now - at > 3 * 86400e3) return null;
  try { return JSON.parse(p.get('user') || 'null'); } catch { return null; }
}

/* ── База ──────────────────────────────────────────────────────────────── */
// Запросы к базе тоже считаем: у бесплатного Cloudflare за один запуск их не больше 50 (см. рассылку всем)
const bump = (C) => { C.calls = (C.calls || 0) + 1; };
const one = (C, sql, ...args) => (bump(C), C.db.prepare(sql).bind(...args).first());
const all = async (C, sql, ...args) => (bump(C), (await C.db.prepare(sql).bind(...args).all()).results || []);
const run = (C, sql, ...args) => (bump(C), C.db.prepare(sql).bind(...args).run());

async function upsertUser(C, u, extra = {}) {
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').slice(0, 100);
  const district = extra.district && districtOf(C, extra.district);
  return one(C, `INSERT INTO users (id, username, name, lang, district, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET username = excluded.username, name = excluded.name,
      lang = COALESCE(NULLIF(excluded.lang, ''), users.lang), district = COALESCE(excluded.district, users.district),
      last_seen = excluded.last_seen, blocked = 0
    RETURNING *`, u.id, u.username || null, name, u.language_code || '', district || null, C.now, C.now);
}

const getUser = (C, id) => one(C, 'SELECT * FROM users WHERE id = ?', id);
const getGroup = (C, district) => one(C, 'SELECT * FROM groups WHERE district = ?', district);
const groupByChat = (C, chatId) => one(C, 'SELECT * FROM groups WHERE chat_id = ?', chatId);
const touch = (C, userId) => run(C, 'UPDATE users SET last_activity = ? WHERE id = ?', C.now, userId);

// Запоминаем каждое сообщение в чате покупателя — чтобы потом удалить
function track(C, userId, userMsg, groupChat = null, groupMsg = null) {
  return run(C, 'INSERT OR REPLACE INTO msgs (user_id, user_msg, group_chat, group_msg, at) VALUES (?, ?, ?, ?, ?)',
    userId, userMsg, groupChat, groupMsg, C.now);
}

async function getMeta(C, k) {
  const r = await one(C, 'SELECT v FROM meta WHERE k = ?', k);
  return r ? r.v : null;
}
const setMeta = (C, k, v) => run(C, 'INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, String(v));

/* ── Отправка в группу с очередью ──────────────────────────────────────── */
// kind: 'relay' (сообщение покупателя, ref = «user_id:user_msg»), 'card' (карточка брони, ref = «order_id:card_msg|topic_msg»),
// 'support' (в ветку поддержки, ref = «chat_id:user_id:user_msg»),
// 'plain' (без продолжения). Если в группе уже есть очередь — встаём в её конец, чтобы не перепутать порядок.
async function groupSend(C, chatId, method, payload, kind = 'plain', ref = '') {
  const q = await one(C, 'SELECT COUNT(*) AS n, MAX(not_before) AS nb FROM outbox WHERE chat_id = ?', chatId);
  let notBefore = q.n ? q.nb : 0;
  if (!q.n) {
    const r = await tg(C, method, payload);
    if (r.ok) { await afterSend(C, kind, ref, r); return r; }
    const wait = r.parameters && r.parameters.retry_after;
    if (!wait) return r;
    notBefore = C.now + wait * 1000;
  }
  await run(C, 'INSERT INTO outbox (chat_id, method, payload, kind, ref, not_before) VALUES (?, ?, ?, ?, ?, ?)',
    chatId, method, kind === 'card' ? '{}' : JSON.stringify(payload), kind, ref, notBefore);
  return { ok: true, queued: true };
}

async function afterSend(C, kind, ref, r) {
  const id = r.result && r.result.message_id;
  if (!id) return;
  if (kind === 'relay') {
    const [userId, userMsg] = ref.split(':').map(Number);
    await run(C, 'UPDATE msgs SET group_msg = ? WHERE user_id = ? AND user_msg = ?', id, userId, userMsg);
  } else if (kind === 'support') { // сообщение в ветке поддержки: запоминаем, чей это покупатель — для ответа свайпом
    const [chat, userId, userMsg] = ref.split(':').map(Number);
    await run(C, 'INSERT OR REPLACE INTO support (group_chat, group_msg, user_id, user_msg, at) VALUES (?, ?, ?, ?, ?)',
      chat, id, userId, userMsg, C.now);
  } else if (kind === 'card') {
    const [orderId, field] = ref.split(':');
    if (field === 'card_msg' || field === 'topic_msg') await run(C, `UPDATE orders SET ${field} = ? WHERE id = ?`, id, Number(orderId));
  }
}

// Карточку строим в момент отправки — чтобы статус был свежим
async function cardPayload(C, orderId, field) {
  const order = await one(C, 'SELECT * FROM orders WHERE id = ?', orderId);
  const group = order && await getGroup(C, order.district);
  const user = order && await getUser(C, order.user_id);
  if (!order || !group || !user) return null;
  const t = await one(C, 'SELECT thread_id FROM topics WHERE user_id = ? AND district = ?', order.user_id, order.district);
  const thread = field === 'card_msg' ? group.orders_thread : t && t.thread_id;
  if (!thread) return null;
  return { chat_id: group.chat_id, message_thread_id: thread, parse_mode: 'HTML', text: orderCard(C, order, user),
    reply_markup: orderButtons(order, group, field === 'card_msg' && order.topic_msg && t ? t.thread_id : null) };
}

async function flushOutbox(C) {
  const rows = await all(C, 'SELECT * FROM outbox WHERE not_before <= ? ORDER BY id LIMIT 12', C.now);
  const paused = new Set();
  const done = [];
  for (const o of rows) {
    if (paused.has(o.chat_id)) continue;
    if (C.calls > CALLS_LIMIT - 8) break; // лимит запросов за запуск — остальное через минуту
    let payload = JSON.parse(o.payload || '{}');
    if (o.kind === 'card') {
      const [orderId, field] = o.ref.split(':');
      payload = await cardPayload(C, Number(orderId), field);
      if (!payload) { done.push(o.id); continue; }
    }
    const r = await tg(C, o.method, payload, 0);
    if (r.ok) { await afterSend(C, o.kind, o.ref, r); done.push(o.id); continue; }
    const wait = r.parameters && r.parameters.retry_after;
    if (wait) {
      paused.add(o.chat_id);
      await run(C, 'UPDATE outbox SET not_before = ? WHERE chat_id = ?', C.now + wait * 1000, o.chat_id);
    } else if (o.tries >= 2) {
      done.push(o.id); // настоящая ошибка — после трёх попыток бросаем
    } else {
      await run(C, 'UPDATE outbox SET tries = tries + 1, not_before = ? WHERE id = ?', C.now + 60e3, o.id);
    }
  }
  if (done.length) await run(C, `DELETE FROM outbox WHERE id IN (${done.map(() => '?').join(',')})`, ...done);
}

/* ── Обновления от Telegram ────────────────────────────────────────────── */
async function handleUpdate(C, u) {
  if (u.message) {
    const m = u.message;
    if (m.chat.type === 'private') return onPrivate(C, m);
    if (m.chat.type === 'supergroup' || m.chat.type === 'group') return onGroup(C, m);
  }
  if (u.callback_query) return onCallback(C, u.callback_query);
  if (u.my_chat_member && u.my_chat_member.chat.type === 'private') {
    const st = u.my_chat_member.new_chat_member.status;
    await run(C, 'UPDATE users SET blocked = ? WHERE id = ?', st === 'kicked' ? 1 : 0, u.my_chat_member.chat.id);
  }
}

const hasContent = (m) => CONTENT_KEYS.some((k) => m[k] != null);

function command(C, m, botName) {
  const t = m.text || '';
  const mt = t.match(/^\/([a-z_]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i);
  if (!mt) return null;
  if (mt[2] && botName && mt[2].toLowerCase() !== botName.toLowerCase()) return null;
  return { name: mt[1].toLowerCase(), args: (mt[3] || '').trim() };
}

/* ── Покупатель пишет боту ── */
async function onPrivate(C, m) {
  const from = m.from;
  if (!from || from.is_bot) return;
  const user = await upsertUser(C, from);
  const L = T[langOf(user.lang)];
  syncSheet(C, from, summary(m), user);
  if (isBanned(user) || (!isAllowed(user) && langBlocked(C, from.language_code))) {
    if ((m.text || '').startsWith('/start')) await tg(C, 'sendMessage', { chat_id: from.id, text: L.denied });
    await noteDenied(C, user, 'в бота');
    return;
  }
  const cmd = command(C, m);
  if (cmd && (cmd.name === 'support' || (cmd.name === 'start' && cmd.args === 'support'))) return enterSupport(C, user);
  // /start и приветствие бота не запоминаем: их не удаляют ни «✅ Выдан», ни «❌ Отмена», ни чистка по времени —
  // чат покупателя не становится пустым
  if (cmd && cmd.name === 'start') {
    const mo = cmd.args.match(/^o(\d+)$/);
    if (mo) {
      const order = await one(C, 'SELECT * FROM orders WHERE id = ? AND user_id = ?', Number(mo[1]) - ORDER_NO_BASE, from.id);
      if (order) { await confirmOrder(C, order, user); await touch(C, from.id); return; }
    }
    await tg(C, 'sendMessage', {
      chat_id: from.id, parse_mode: 'HTML', text: L.hello, reply_markup: helloButtons(C, L),
    });
    await touch(C, from.id);
    return;
  }
  if (!hasContent(m)) return;
  await touch(C, from.id);
  if (await inSupport(C, user, m)) return relaySupport(C, user, m);
  if (!user.district || !C.cfg.districts.includes(user.district)) {
    if (C.cfg.districts.length === 1) {
      user.district = C.cfg.districts[0];
      await run(C, 'UPDATE users SET district = ? WHERE id = ?', user.district, from.id);
    } else {
      await track(C, from.id, m.message_id);
      const waiting = await one(C, 'SELECT COUNT(*) AS n FROM pending WHERE user_id = ?', from.id);
      await run(C, 'INSERT OR IGNORE INTO pending (user_id, message_id) VALUES (?, ?)', from.id, m.message_id);
      if (!waiting.n) await askDistrict(C, user);
      return;
    }
  }
  await relayToGroup(C, user, m);
}

function summary(m) {
  if (m.text) return m.text.slice(0, 300);
  if (m.caption) return m.caption.slice(0, 300);
  const kind = CONTENT_KEYS.find((k) => m[k] != null);
  return kind ? `[${kind}]` : '';
}

async function askDistrict(C, user) {
  const L = T[langOf(user.lang)];
  const r = await tg(C, 'sendMessage', {
    chat_id: user.id, text: L.pickDistrict,
    reply_markup: { inline_keyboard: C.cfg.districts.map((d) => [{ text: `📍 ${d}`, callback_data: `d:${d}` }]) },
  });
  if (r.ok) await track(C, user.id, r.result.message_id);
}

// Куда переслать сообщение покупателя. Ответ на сообщение из группы — в ту же группу. Есть открытая бронь — в группу
// его района (даже если в магазине потом выбрали другой район: цены по районам разные, покупатель может просто
// посмотреть). Иначе — в группу района, выбранного в магазине.
async function chatGroup(C, user, m) {
  if (m.reply_to_message) {
    const g = await one(C, 'SELECT g.* FROM msgs s JOIN groups g ON g.chat_id = s.group_chat WHERE s.user_id = ? AND s.user_msg = ?',
      user.id, m.reply_to_message.message_id);
    if (g) return g;
  }
  const g = await one(C, `SELECT g.* FROM orders o JOIN groups g ON g.district = o.district
    WHERE o.user_id = ? AND o.status IN ('new', 'taken') ORDER BY o.id DESC LIMIT 1`, user.id);
  return g || getGroup(C, user.district);
}

// Сообщение покупателя → тема в группе района
async function relayToGroup(C, user, m) {
  const group = await chatGroup(C, user, m);
  if (!group) {
    const r = await tg(C, 'sendMessage', { chat_id: user.id, text: T[langOf(user.lang)].notReady });
    if (r.ok) await track(C, user.id, r.result.message_id);
    await track(C, user.id, m.message_id);
    return false;
  }
  // покупатель написал — значит, ответил боту: напоминать уже не нужно
  await run(C, `UPDATE orders SET answered_at = ? WHERE user_id = ? AND district = ? AND status = 'taken'
    AND asked_at IS NOT NULL AND answered_at IS NULL`, C.now, user.id, group.district);
  let replyTo = null;
  if (m.reply_to_message) {
    const map = await one(C, 'SELECT group_msg FROM msgs WHERE user_id = ? AND user_msg = ?', user.id, m.reply_to_message.message_id);
    if (map && map.group_msg) replyTo = map.group_msg;
  }
  await track(C, user.id, m.message_id, group.chat_id, null);
  const send = async (thread) => groupSend(C, group.chat_id, 'copyMessage', {
    chat_id: group.chat_id, from_chat_id: user.id, message_id: m.message_id, message_thread_id: thread,
    reply_parameters: replyTo ? { message_id: replyTo, allow_sending_without_reply: true } : undefined,
  }, 'relay', `${user.id}:${m.message_id}`);
  let thread;
  try {
    thread = await ensureTopic(C, user, group);
  } catch (e) {
    console.log(String(e));
    const n = await tg(C, 'sendMessage', { chat_id: user.id, text: T[langOf(user.lang)].notReady });
    if (n.ok) await track(C, user.id, n.result.message_id);
    return false;
  }
  let r = await send(thread);
  if (!r.ok && /TOPIC_CLOSED/i.test(r.description || '')) {
    await tg(C, 'reopenForumTopic', { chat_id: group.chat_id, message_thread_id: thread });
    r = await send(thread);
  } else if (!r.ok && TOPIC_GONE.test(r.description || '')) {
    await forgetTopic(C, user.id, group.district, thread);
    thread = await ensureTopic(C, user, group);
    r = await send(thread);
  }
  return r.ok;
}

// Тема покупателя в группе района: находим или создаём
async function ensureTopic(C, user, group) {
  const t = await one(C, 'SELECT thread_id FROM topics WHERE user_id = ? AND district = ?', user.id, group.district);
  if (t) return t.thread_id;
  const order = await lastOrder(C, user.id, group.district);
  const r = await tg(C, 'createForumTopic', { chat_id: group.chat_id, name: topicName(user, order) }, 20);
  if (!r.ok) throw new Error(`не удалось создать тему: ${r.description}`);
  const thread = r.result.message_thread_id;
  const saved = await one(C, `INSERT INTO topics (user_id, district, thread_id) VALUES (?, ?, ?)
    ON CONFLICT(user_id, district) DO UPDATE SET thread_id = topics.thread_id RETURNING thread_id`, user.id, group.district, thread);
  if (saved.thread_id !== thread) { // одновременно создали две темы — лишнюю убираем
    await tg(C, 'deleteForumTopic', { chat_id: group.chat_id, message_thread_id: thread });
    return saved.thread_id;
  }
  await groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: thread, parse_mode: 'HTML', text: await userCard(C, user) });
  // Тема появляется по «🙋 Беру» или с первым сообщением покупателя. Его открытые брони — карточкой в тему (и заметка,
  // если бот уже написал покупателю), а у карточки в «Бронях» появляется кнопка «💬 Открыть чат».
  const open = await all(C, `SELECT * FROM orders WHERE user_id = ? AND district = ? AND status IN ('new', 'taken') ORDER BY id`, user.id, group.district);
  for (const o of open) {
    await cardToTopic(C, o, group, user, thread);
    if (o.asked_at) await groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: thread, text: ASK_NOTE });
    if (o.card_msg) await tg(C, 'editMessageReplyMarkup', { chat_id: group.chat_id, message_id: o.card_msg, reply_markup: orderButtons(o, group, thread) });
  }
  return thread;
}

// Карточка брони в ветку «📋 Брони» (номер сообщения запоминается в orders.card_msg). Ветку удалили — создаём её заново,
// а карточки остальных броней вернёт repairCards
async function cardToOrders(C, order, group, user, thread) {
  const send = () => groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: group.orders_thread, parse_mode: 'HTML',
    text: orderCard(C, order, user), reply_markup: orderButtons(order, group, thread) }, 'card', `${order.id}:card_msg`);
  const sent = await send();
  if (sent.ok || !TOPIC_GONE.test(sent.description || '')) return sent;
  const t = await makeWorkTopic(C, group.chat_id, 'orders');
  if (!t.thread) return sent;
  group.orders_thread = t.thread;
  await queueRepair(C, group.district);
  return send();
}

// Карточка брони в тему покупателя (ссылка на неё запоминается в orders.topic_msg)
function cardToTopic(C, order, group, user, thread) {
  return groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: thread, parse_mode: 'HTML',
    text: orderCard(C, order, user), reply_markup: orderButtons(order, group, null) }, 'card', `${order.id}:topic_msg`);
}

async function userCard(C, user) {
  const s = await one(C, `SELECT COUNT(*) AS n, MAX(created_at) AS last FROM orders WHERE user_id = ? AND status = 'done'`, user.id);
  const nick = user.username ? `@${esc(user.username)}` : 'без ника';
  return [
    `👤 <b>${esc(user.name || 'Без имени')}</b> · ${nick}`,
    `<a href="tg://user?id=${user.id}">ID ${user.id}</a> · язык: ${esc(user.lang || '—')} · с ${dateTime(C, user.first_seen || C.now).slice(0, 10)}`,
    `Выданных броней: ${s.n}${s.last ? ` · последняя ${dateTime(C, s.last).slice(0, 10)}` : ''}`,
    '',
    'Пишите сюда — покупатель получит сообщение от бота, вашего имени он не увидит.',
    'Сообщение, которое начинается с «!», покупателю не уходит — это заметка для своих.',
  ].join('\n');
}

function topicName(user, order) {
  const st = isBanned(user) ? '⛔' : order ? STATUS[order.status].icon : '💬';
  const who = order && order.staff && order.status === 'taken' ? ` — ${order.staff}` : '';
  const no = order ? `№${orderNo(order.id)} · ` : '';
  return `${st} ${no}${userLabel(user)}${who}`.slice(0, 128);
}

const lastOrder = (C, userId, district) =>
  one(C, 'SELECT * FROM orders WHERE user_id = ? AND district = ? ORDER BY id DESC LIMIT 1', userId, district);

// Telegram так отвечает про тему, которую удалили в группе
const TOPIC_GONE = /thread not found|TOPIC_DELETED|TOPIC_ID_INVALID/i;
// …а так — про сообщение, которое удалили или которое не его
const MSG_GONE = /message to edit not found|MESSAGE_ID_INVALID|can't be edited/i;

// Тему покупателя удалили руками: забываем её и карточки в ней. Новая появится, когда покупатель напишет.
async function forgetTopic(C, userId, district, thread) {
  await C.db.batch([
    C.db.prepare('DELETE FROM topics WHERE user_id = ? AND district = ? AND thread_id = ?').bind(userId, district, thread),
    C.db.prepare('UPDATE orders SET topic_msg = NULL WHERE user_id = ? AND district = ?').bind(userId, district),
  ]);
}

// Название темы — по последней брони покупателя. Заодно проверяем, жива ли тема (её могли удалить в группе):
// возвращает номер темы или null — тогда ссылку «💬 Открыть чат» не показываем.
async function renameTopic(C, user, group) {
  const t = await one(C, 'SELECT thread_id FROM topics WHERE user_id = ? AND district = ?', user.id, group.district);
  if (!t) return null;
  const order = await lastOrder(C, user.id, group.district);
  const r = await tg(C, 'editForumTopic', { chat_id: group.chat_id, message_thread_id: t.thread_id, name: topicName(user, order) }, 0);
  if (!r.ok && TOPIC_GONE.test(r.description || '')) {
    await forgetTopic(C, user.id, group.district, t.thread_id);
    return null;
  }
  return t.thread_id; // «TOPIC_NOT_MODIFIED» — название то же, тема на месте
}

/* ── Группа менеджеров ── */
async function onGroup(C, m) {
  const me = await botUser(C);
  const cmd = command(C, m, me.username);
  if (cmd && cmd.name === 'bind') return bindGroup(C, m, cmd.args);
  const group = await groupByChat(C, m.chat.id);
  if (!group) return;
  if (cmd) {
    if (!(await isStaff(C, m.chat.id, m))) return;
    if (cmd.name === 'stats') return sendStats(C, m, group, cmd.args);
    if (cmd.name === 'clients') return sendClients(C, m, group);
    if (cmd.name === 'ban' || cmd.name === 'unban') return banFromTopic(C, m, group, cmd.name === 'ban');
    if (cmd.name === 'help') return reply(C, m, helpText(C));
    return;
  }
  const thread = m.is_topic_message ? m.message_thread_id : null;
  if (!thread || thread === group.orders_thread) return;
  if (m.from && m.from.is_bot && !m.sender_chat) return;
  if (!hasContent(m)) return;
  if (thread === group.bcast_thread) return bcastFromGroup(C, m, group);
  if (thread === group.support_thread) return supportFromGroup(C, m, group);
  const topic = await one(C, 'SELECT user_id FROM topics WHERE district = ? AND thread_id = ?', group.district, thread);
  if (!topic) return;
  if ((m.text || m.caption || '').trimStart().startsWith('!')) return; // заметка для своих
  if (!(await isStaff(C, m.chat.id, m))) {
    return reply(C, m, '⛔ Отвечать покупателям могут только администраторы этой группы.');
  }
  const user = await getUser(C, topic.user_id);
  if (!user) return;
  if (isBanned(user)) return reply(C, m, '⛔ Покупатель заблокирован — сообщение не отправлено. Разблокировать: /unban');
  let replyTo = null;
  const rt = m.reply_to_message;
  if (rt && rt.message_id !== thread) {
    const map = await one(C, 'SELECT user_msg FROM msgs WHERE group_chat = ? AND group_msg = ?', m.chat.id, rt.message_id);
    if (map) replyTo = map.user_msg;
  }
  const r = await tg(C, 'copyMessage', {
    chat_id: user.id, from_chat_id: m.chat.id, message_id: m.message_id, protect_content: true,
    reply_parameters: replyTo ? { message_id: replyTo, allow_sending_without_reply: true } : undefined,
  });
  if (!r.ok) {
    if (r.error_code === 403) {
      await run(C, 'UPDATE users SET blocked = 1 WHERE id = ?', user.id);
      return reply(C, m, '⚠️ Не доставлено: покупатель заблокировал бота или удалил чат.');
    }
    return reply(C, m, `⚠️ Не доставлено: ${esc(r.description || 'ошибка Telegram')}`);
  }
  await track(C, user.id, r.result.message_id, m.chat.id, m.message_id);
  await touchOrder(C, user.id);
  // первый ответ менеджера закрепляет за ним новые брони покупателя (бот тогда покупателю сам не пишет)
  const fresh = await all(C, `SELECT * FROM orders WHERE user_id = ? AND district = ? AND status = 'new' ORDER BY id`, user.id, group.district);
  for (const o of fresh) {
    if (await setStatus(C, o, 'taken', staffName(m), group, user) && !o.topic_msg) await cardToTopic(C, o, group, user, thread);
  }
}

const staffName = (x) => (x.sender_chat ? 'админ' : (x.from && (x.from.first_name || x.from.username)) || 'менеджер').slice(0, 30);

async function reply(C, m, html) {
  return tg(C, 'sendMessage', {
    chat_id: m.chat.id, message_thread_id: m.is_topic_message ? m.message_thread_id : undefined, parse_mode: 'HTML', text: html,
    reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true },
  });
}

// Отвечать покупателям и нажимать кнопки могут администраторы группы и владельцы
async function isStaff(C, chatId, x) {
  if (x.sender_chat && x.sender_chat.id === chatId) return true; // администратор пишет анонимно от имени группы
  const id = x.from && x.from.id;
  if (!id) return false;
  if (C.cfg.owners.includes(id)) return true;
  const key = `${chatId}:${id}`;
  const hit = memo.staff.get(key);
  if (hit && C.now - hit.at < 5 * 60e3) return hit.ok;
  const r = await tg(C, 'getChatMember', { chat_id: chatId, user_id: id });
  const ok = Boolean(r.ok && ['creator', 'administrator'].includes(r.result.status));
  memo.staff.set(key, { ok, at: C.now });
  return ok;
}

async function bindGroup(C, m, args) {
  if (!m.from || !C.cfg.owners.includes(m.from.id)) return;
  const district = districtOf(C, args);
  if (!district) return reply(C, m, `Укажите район: ${C.cfg.districts.map((d) => `<code>/bind ${esc(d)}</code>`).join(' или ')}`);
  if (!m.chat.is_forum) return reply(C, m, '⚠️ Включите в группе «Темы»: настройки группы → Темы. Потом снова отправьте команду.');
  const me = await botUser(C);
  const r = await tg(C, 'getChatMember', { chat_id: m.chat.id, user_id: me.id });
  const rights = r.ok ? r.result : {};
  const missing = [];
  if (rights.status !== 'administrator') missing.push('сделать бота администратором');
  else {
    if (!rights.can_manage_topics) missing.push('право «Управление темами»');
    if (!rights.can_pin_messages) missing.push('право «Закреплять сообщения»');
  }
  if (missing.length) return reply(C, m, `⚠️ Боту нужно: ${missing.join(', ')}. Потом снова отправьте команду.`);
  const old = await getGroup(C, district);
  const mine = await groupByChat(C, m.chat.id);
  const again = Boolean(old && old.chat_id === m.chat.id); // повторная команда — проверяем, что всё на месте
  const work = {
    orders: await workTopic(C, m.chat.id, 'orders', again ? old.orders_thread : null),
    bcast: await workTopic(C, m.chat.id, 'bcast', mine && mine.bcast_thread),
    support: await workTopic(C, m.chat.id, 'support', mine && mine.support_thread),
  };
  const alive = Object.keys(work).filter((kind) => work[kind]);
  if (!work.orders) {
    const t = await makeWorkTopic(C, m.chat.id, 'orders');
    if (!t.thread) return reply(C, m, `⚠️ Не получилось создать тему «Брони»: ${esc(t.why)}`);
    work.orders = t.thread;
  }
  await run(C, 'DELETE FROM groups WHERE chat_id = ? AND district != ?', m.chat.id, district);
  await run(C, 'INSERT OR REPLACE INTO groups (district, chat_id, orders_thread, bcast_thread, support_thread) VALUES (?, ?, ?, ?, ?)',
    district, m.chat.id, work.orders, work.bcast, work.support);
  if (old && old.chat_id !== m.chat.id) await run(C, 'DELETE FROM topics WHERE district = ?', district); // новая группа — темы заведутся заново
  for (const kind of ['bcast', 'support']) if (!work[kind]) await makeWorkTopic(C, m.chat.id, kind);
  if (again) { // из группы могли удалить сообщения бота: памятки возвращаем сразу, карточки — по расписанию
    for (const kind of alive) await syncMemo(C, m.chat.id, kind, work[kind]);
    await queueRepair(C, district);
  }
  return reply(C, m, `✅ Группа подключена к району <b>${esc(district)}</b>. Брони — в теме «${ORDERS_TOPIC}», каждый покупатель — отдельной темой, `
    + `сообщение всем, кто пользуется ботом, — в ветке «${BCAST_TOPIC}», обращения в поддержку — в ветке «${SUPPORT_TOPIC}».`
    + `${again ? '\n\nВетки и памятки проверены: что удалили — вернулось. Удалённые карточки броней бот пришлёт в ближайшие минуты.' : ''}`);
}

function helpText(C) {
  return [
    '📋 <b>Как здесь работать</b>',
    '',
    '• Новые брони приходят сюда карточками — только сюда, тема с покупателем ещё не создаётся. «🙋 Беру» — бронь ваша: появляется тема-чат с покупателем и карточкой брони (кнопка «💬 Открыть чат»), второй менеджер увидит, что бронь занята. После этого появляются «✅ Выдан» (товар отдан, бронь закрыта и идёт в статистику вкусов) и «❌ Отмена».',
    `• После «🙋 Беру» бот сам пишет покупателю, что бронь взята, предупреждает, что оплата при встрече и только наличными, просит взять документ и спрашивает, во сколько он заберёт товар.${C.cfg.answerMin ? ` Не ответил за ${dur(C.cfg.answerMin)} — бот напомнит ему (там же кнопка «Отменить бронь») и сообщит сюда.` : ''}`,
    '• Куда подойти, покупателю пишете вы. <b>При встрече проверьте документ: продаём только с 18 лет.</b> Бронь — не покупка: человек смотрит товар и может отказаться, тогда «❌ Отмена».',
    '• Каждый покупатель — отдельная тема. Она появляется по «🙋 Беру» (если тема с прошлых броней есть — бронь придёт в неё) или когда покупатель сам напишет. Пишите в неё — покупатель получит сообщение от бота, вашего имени он не увидит. Первый ответ сам закрепляет за вами новые брони покупателя (тогда бот покупателю сам не пишет).',
    '• Сообщение, которое начинается с «!», покупателю не уходит — заметка для своих.',
    '• «✅ Выдан» сразу удаляет всю переписку у покупателя (даже если у него есть ещё бронь в работе), кроме /start и приветствия бота. Пока бронь в работе — переписка остаётся.',
    '• «❌ Отмена» тоже удаляет переписку, а потом бот пишет покупателю, что бронь отменена. Нажали по ошибке — «↩️ Вернуть в работу».',
    `• Без брони переписка у покупателя удаляется через ${C.cfg.cleanH} ч после последнего сообщения. Здесь история остаётся.`,
    `• Если бронь ${C.cfg.remindMin} минут никто не взял — бот напомнит.`,
    `• «${BCAST_TOPIC}» — что администратор напишет в эту ветку, бот отправит всем, кто пользуется ботом (покупателям всех районов). Начинается с «!» — не отправляется. Отправили по ошибке — «🗑 Удалить у всех» под отчётом.`,
    `• «${SUPPORT_TOPIC}» — обращения покупателей в поддержку («Написать в поддержку» в магазине, «🆘 Служба поддержки» в боте). Ответить — свайп влево по сообщению покупателя. Туда же бот пишет, если кого-то не пустило в магазин, с кнопкой «✅ Пустить» (нажимает владелец).`,
    '',
    '/stats — статистика вкусов (таблица файлом)',
    '/clients — список покупателей (файл)',
    '/ban и /unban — в теме покупателя: заблокировать / разблокировать',
  ].join('\n');
}

// Рабочие ветки группы: в какой колонке groups номер, название, цвет, закреплённая памятка и где в meta её номер
const workTopics = (C) => ({
  orders: { col: 'orders_thread', name: ORDERS_TOPIC, color: 0xFFD67E, memo: helpText(C), key: 'help' },
  bcast: { col: 'bcast_thread', name: BCAST_TOPIC, color: 0xFB6F5F, memo: BCAST_MEMO, key: 'memo_bcast' },
  support: { col: 'support_thread', name: SUPPORT_TOPIC, color: 0x6FB9F0, memo: SUPPORT_MEMO, key: 'memo_support' },
});

// Номер ветки, если она жива (заодно возвращаем ей название), или null — её удалили в группе
async function workTopic(C, chatId, kind, thread) {
  if (!thread) return null;
  const e = await tg(C, 'editForumTopic', { chat_id: chatId, message_thread_id: thread, name: workTopics(C)[kind].name }, 0);
  return !e.ok && TOPIC_GONE.test(e.description || '') ? null : thread;
}

// Создаём рабочую ветку с закреплённой памяткой. Возвращает { thread } или { why } — что ответил Telegram
async function makeWorkTopic(C, chatId, kind) {
  const w = workTopics(C)[kind];
  const t = await tg(C, 'createForumTopic', { chat_id: chatId, name: w.name, icon_color: w.color });
  if (!t.ok) return { why: t.description };
  const thread = t.result.message_thread_id;
  await run(C, `UPDATE groups SET ${w.col} = ? WHERE chat_id = ?`, thread, chatId);
  await postMemo(C, chatId, kind, thread);
  return { thread };
}

async function postMemo(C, chatId, kind, thread) {
  const w = workTopics(C)[kind];
  const h = await tg(C, 'sendMessage', { chat_id: chatId, message_thread_id: thread, parse_mode: 'HTML', text: w.memo });
  if (!h.ok) return false;
  await tg(C, 'pinChatMessage', { chat_id: chatId, message_id: h.result.message_id, disable_notification: true });
  await setMeta(C, `${w.key}:${chatId}`, h.result.message_id);
  return true;
}

// Памятка: обновляем её текст, а если её удалили — присылаем новую и закрепляем. false — не вышло, попробовать позже
async function syncMemo(C, chatId, kind, thread) {
  const w = workTopics(C)[kind];
  // Номер памятки бот запоминает, когда её отправляет. У веток, созданных раньше, памятка — первое сообщение
  // после создания ветки (getChat закреплённые в темах не показывает).
  const id = Number(await getMeta(C, `${w.key}:${chatId}`)) || thread + 1;
  const r = await tg(C, 'editMessageText', { chat_id: chatId, message_id: id, parse_mode: 'HTML', text: w.memo });
  if (r.ok || /not modified/i.test(r.description || '')) return true;
  return MSG_GONE.test(r.description || '') ? postMemo(C, chatId, kind, thread) : false;
}

// Поменялся текст памяток — обновляем их и название ветки «📋 Брони» во всех группах (раз, по расписанию)
async function refreshHelp(C) {
  const work = workTopics(C);
  const text = Object.values(work).map((w) => w.memo).join('\n');
  const hash = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)))).slice(0, 16);
  if (await getMeta(C, 'help_hash') === hash) return;
  for (const g of await all(C, 'SELECT * FROM groups')) {
    await workTopic(C, g.chat_id, 'orders', g.orders_thread);
    for (const kind of Object.keys(work)) {
      if (g[work[kind].col] && !(await syncMemo(C, g.chat_id, kind, g[work[kind].col]))) return; // попробуем через минуту
    }
  }
  await setMeta(C, 'help_hash', hash);
}

/* ── Вернуть удалённое из группы ── */
// Из группы удалили сообщения бота (в Telegram легко нажать «Удалить все сообщения от HORN HUB») — пустые ветки Telegram
// прячет из списка. Владелец ещё раз отправляет /bind <район>: ветки и памятки возвращаются сразу, а карточки броней
// (в «📋 Брони» и в темах покупателей) — отсюда, по REPAIR_CHUNK броней в минуту. Кто что писал, вернуть нельзя:
// текстов переписки бот не хранит. В meta repair = {"<район>": id последней проверенной брони}.
const REPAIR_CHUNK = 2; // у бесплатного Cloudflare не больше 50 запросов за запуск (см. CALLS_LIMIT)
const REPAIR_LAST = 30; // последние брони района; открытые проверяем все

async function queueRepair(C, district) {
  let job = {};
  try { job = JSON.parse(await getMeta(C, 'repair')) || {}; } catch (e) { /* заданий не было */ }
  await setMeta(C, 'repair', JSON.stringify({ ...job, [district]: 0 }));
}

async function repairCards(C) {
  if (C.calls > 20) return; // этот запуск уже занят очередью сообщений — продолжим через минуту
  const raw = await getMeta(C, 'repair');
  let job = null;
  try { job = JSON.parse(raw); } catch (e) { /* нет задания */ }
  const district = job && Object.keys(job)[0];
  if (!district) return;
  const group = await getGroup(C, district);
  if (group && await one(C, 'SELECT 1 AS x FROM outbox WHERE chat_id = ? LIMIT 1', group.chat_id)) return; // сначала очередь
  const rows = group ? await all(C, `SELECT * FROM orders WHERE district = ? AND id > ? AND (status IN ('new', 'taken')
    OR id IN (SELECT id FROM orders WHERE district = ? ORDER BY id DESC LIMIT ?)) ORDER BY id LIMIT ?`,
  district, Number(job[district]) || 0, district, REPAIR_LAST, REPAIR_CHUNK) : [];
  const next = { ...job };
  if (rows.length < REPAIR_CHUNK) delete next[district]; else next[district] = rows[rows.length - 1].id;
  const claim = await run(C, "UPDATE meta SET v = ? WHERE k = 'repair' AND v = ?", JSON.stringify(next), raw);
  if (!claim.meta || !claim.meta.changes) return; // этим уже занят другой запуск
  for (const o of rows) await repairOrder(C, o, group);
}

// Карточки одной брони: какие целы — обновляем, каких нет — присылаем заново
async function repairOrder(C, o, group) {
  const user = await getUser(C, o.user_id);
  if (!user) return;
  const lost = async (id, thread) => {
    const r = await tg(C, 'editMessageText', { chat_id: group.chat_id, message_id: id, parse_mode: 'HTML',
      text: orderCard(C, o, user), reply_markup: orderButtons(o, group, thread) });
    return !r.ok && MSG_GONE.test(r.description || '');
  };
  const t = await one(C, 'SELECT thread_id FROM topics WHERE user_id = ? AND district = ?', user.id, o.district);
  let thread = t ? t.thread_id : null;
  if (thread && !(await topicExists(C, group.chat_id, thread))) { // тему покупателя удалили целиком — её не возвращаем
    await forgetTopic(C, user.id, o.district, thread);
    thread = null;
  }
  if (!thread) o.topic_msg = null;
  if (o.topic_msg && await lost(o.topic_msg, null)) {
    const first = await one(C, 'SELECT MIN(id) AS id FROM orders WHERE user_id = ? AND district = ? AND topic_msg IS NOT NULL', user.id, o.district);
    if (first.id === o.id) { // над первой карточкой — кто этот покупатель
      await groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: thread, parse_mode: 'HTML', text: await userCard(C, user) });
    }
    await cardToTopic(C, o, group, user, thread);
  }
  const link = o.topic_msg ? thread : null;
  if (!o.card_msg || await lost(o.card_msg, link)) await cardToOrders(C, o, group, user, link);
}

async function banFromTopic(C, m, group, ban) {
  const topic = m.is_topic_message && await one(C, 'SELECT user_id FROM topics WHERE district = ? AND thread_id = ?', group.district, m.message_thread_id);
  if (!topic) return reply(C, m, 'Команду нужно отправить в теме покупателя.');
  await run(C, 'UPDATE users SET banned = ? WHERE id = ?', ban ? 1 : 0, topic.user_id);
  const user = await getUser(C, topic.user_id);
  await renameTopic(C, user, group);
  return reply(C, m, ban ? '⛔ Покупатель заблокирован: его сообщения и брони больше не принимаются.' : '✅ Покупатель разблокирован.');
}

/* ── Кнопки ── */
async function onCallback(C, q) {
  const answer = (t) => tg(C, 'answerCallbackQuery', { callback_query_id: q.id, text: t });
  if (!q.message) return answer();
  if (q.message.chat.type === 'private') return onBuyerButton(C, q, answer);
  const mb = (q.data || '').match(/^b:(\d+):del$/);
  if (mb) return bcastUndo(C, q, Number(mb[1]), answer);
  const ma = (q.data || '').match(/^a:(\d+):([01])$/);
  if (ma) return allowFromButton(C, q, Number(ma[1]), ma[2] === '1', answer);
  const mo = (q.data || '').match(/^o:(\d+):(take|done|cancel|reopen)$/);
  if (!mo) return answer();
  const order = await one(C, 'SELECT * FROM orders WHERE id = ?', Number(mo[1]));
  const group = order && await getGroup(C, order.district);
  if (!order || !group || group.chat_id !== q.message.chat.id) return answer('Бронь не найдена');
  if (!(await isStaff(C, q.message.chat.id, q))) return answer('Только администраторы группы');
  const act = mo[2];
  const was = order.status;
  // «✅ Выдан» и «❌ Отмена» — только у взятой брони: сначала «🙋 Беру»
  const from = { take: ['new'], done: ['taken'], cancel: ['taken'], reopen: ['done', 'cancelled'] }[act];
  const next = { take: 'taken', done: 'done', cancel: 'cancelled', reopen: 'taken' }[act];
  // «Беру» и «Вернуть в работу» записывают бронь на нажавшего, «Выдан» и «Отмена» оставляют того, кто брал
  const staff = next === 'taken' || !order.staff ? staffName(q) : order.staff;
  const res = from.includes(was) && await setStatus(C, order, next, staff, group);
  if (!res) { // из этого статуса так нельзя — или другой менеджер нажал раньше
    const now = (await one(C, 'SELECT status, staff FROM orders WHERE id = ?', order.id)) || order;
    return answer(now.status === 'new' ? 'Сначала нажмите «🙋 Беру»' : `Уже изменили: ${STATUS[now.status].label}${now.staff ? ` (${now.staff})` : ''}`);
  }
  const told = (sent) => (sent.id ? 'Бот сообщил покупателю' : sent.why === 'blocked' ? '⚠️ Покупатель заблокировал бота' : 'Покупателю не сообщили');
  if (act === 'done') return answer('✅ Товар выдан. Переписка у покупателя удалена');
  if (act === 'cancel') { // переписку у покупателя setStatus уже удалил — теперь сообщаем об отмене
    const sent = await notifyBuyer(C, order, group, 'cancelled');
    return answer(`❌ Отменена. Переписка у покупателя удалена. ${told(sent)}`);
  }
  // «🙋 Беру» и «↩️ Вернуть в работу»: тема-чат с покупателем и карточкой брони, в «Бронях» — кнопка «💬 Открыть чат»
  const chat = await openChat(C, order, group);
  if (act === 'take') {
    return answer(`🙋 Бронь ваша. ${chat ? 'Чат — кнопка «💬 Открыть чат».' : '⚠️ Тему-чат создать не удалось.'} ${TAKE_NOTE[await askBuyer(C, order, group)]}`);
  }
  // Возврат отменённого покупатель узнаёт от бота. Возврат выданного — нет: у него переписка уже удалена.
  if (was === 'done') return answer('↩️ Снова в работе, бронь ваша');
  return answer(`↩️ Снова в работе, бронь ваша. ${told(await notifyBuyer(C, order, group, 'reopened'))}`);
}

// Кнопки в чате покупателя: выбор района и «❌ Отменить бронь» в напоминании
async function onBuyerButton(C, q, answer) {
  const data = q.data || '';
  const user = await getUser(C, q.from.id);
  if (!user || isBanned(user)) return answer();
  const L = T[langOf(user.lang)];
  const msg = { chat_id: user.id, message_id: q.message.message_id };
  if (data === 's') {
    await answer();
    if (!isAllowed(user) && langBlocked(C, user.lang)) return;
    return enterSupport(C, user);
  }
  if (data === 's:x') {
    await run(C, 'UPDATE users SET support_until = 0 WHERE id = ?', user.id);
    await tg(C, 'editMessageText', { ...msg, parse_mode: 'HTML', text: L.supportEnd });
    return answer();
  }
  if (data.startsWith('d:')) {
    const district = districtOf(C, data.slice(2));
    if (!district) return answer();
    await run(C, 'UPDATE users SET district = ? WHERE id = ?', district, user.id);
    user.district = district;
    await tg(C, 'editMessageText', { ...msg, parse_mode: 'HTML', text: fill(L.district, { d: esc(district) }) });
    await answer();
    const waiting = await all(C, 'SELECT message_id FROM pending WHERE user_id = ? ORDER BY message_id', user.id);
    await run(C, 'DELETE FROM pending WHERE user_id = ?', user.id);
    for (const w of waiting) await relayToGroup(C, user, { message_id: w.message_id });
    return;
  }
  const mx = data.match(/^x:(\d+)$/);
  if (!mx) return answer();
  const order = await one(C, 'SELECT * FROM orders WHERE id = ? AND user_id = ?', Number(mx[1]), user.id);
  const group = order && await getGroup(C, order.district);
  const res = group && ['new', 'taken'].includes(order.status) && await setStatus(C, order, 'cancelled', 'покупатель', group, user);
  if (!res) { // товар уже выдан или бронь отменена — кнопка больше не нужна
    await tg(C, 'editMessageReplyMarkup', msg);
    return answer(L.closed);
  }
  await answer();
  // переписку (и само напоминание) setStatus удалил — сообщение об отмене приходит заново
  await notifyBuyer(C, order, group, 'cancelled');
  await touch(C, user.id);
  await groupSend(C, group.chat_id, 'sendMessage', {
    chat_id: group.chat_id, message_thread_id: group.orders_thread, parse_mode: 'HTML',
    text: `❌ Покупатель сам отменил бронь <b>№${orderNo(order.id)}</b> — кнопкой в напоминании.`,
    reply_parameters: order.card_msg ? { message_id: order.card_msg, allow_sending_without_reply: true } : undefined,
  });
}

// Статус меняется, только если бронь всё ещё в том статусе, в каком её прочитали: если двое нажали одновременно,
// сработает одно нажатие. Возвращает null, если кто-то успел раньше, иначе { wiped } — удалена ли переписка у покупателя:
// «✅ Выдан» и «❌ Отмена» удаляют её всю, даже если у покупателя есть ещё открытая бронь (в группе история остаётся).
async function setStatus(C, order, status, staff, group, user) {
  const r = await run(C, 'UPDATE orders SET status = ?, staff = ?, updated_at = ? WHERE id = ? AND status = ?',
    status, staff, C.now, order.id, order.status);
  if (!r.meta || !r.meta.changes) return null;
  Object.assign(order, { status, staff, updated_at: C.now });
  user ||= await getUser(C, order.user_id);
  const thread = await renameTopic(C, user, group); // название темы — по статусу; удалённую тему бот забывает
  const card = orderCard(C, order, user);
  if (order.card_msg) {
    await tg(C, 'editMessageText', { chat_id: group.chat_id, message_id: order.card_msg, parse_mode: 'HTML', text: card,
      reply_markup: orderButtons(order, group, thread) });
  }
  if (order.topic_msg && thread) {
    await tg(C, 'editMessageText', { chat_id: group.chat_id, message_id: order.topic_msg, parse_mode: 'HTML', text: card,
      reply_markup: orderButtons(order, group, null) });
  }
  if (status !== 'done' && status !== 'cancelled') return { wiped: false };
  await wipeChat(C, order.user_id);
  return { wiped: true };
}

// «🙋 Беру»: бот сам пишет покупателю, что бронь взята, предупреждает, что оплата при встрече и только наличными, просит
// взять документ и спрашивает, во сколько он заберёт товар — чтобы не тянуть переписку. В теме покупателя остаётся заметка «🤖 Бот написал покупателю…».
// Если менеджер сначала ответил сам (первый ответ тоже берёт бронь), бот ничего не пишет.
const ASK_NOTE = '🤖 Бот написал покупателю, что бронь взята в работу, предупредил, что оплата при встрече и только наличными, попросил взять документ и спросил, во сколько он заберёт товар.\n\nНапишите ему, куда подойти. При встрече проверьте документ: продаём только с 18 лет.';

// Что видит менеджер после «🙋 Беру»
const TAKE_NOTE = {
  asked: 'Бот предупредил покупателя про наличные и документ и спросил, во сколько он заберёт',
  banned: 'Покупатель заблокирован — бот ему не пишет',
  blocked: '⚠️ Покупатель заблокировал бота — сообщение не доставлено',
  failed: '⚠️ Сообщение покупателю не доставлено',
};

async function askBuyer(C, order, group) {
  const user = await getUser(C, order.user_id);
  const sent = await tellBuyer(C, user, { text: fill(T[langOf(user && user.lang)].taken, { n: orderNo(order.id) }) }, group.chat_id);
  if (!sent.id) return sent.why;
  await run(C, 'UPDATE orders SET asked_at = ? WHERE id = ?', C.now, order.id); // для напоминания, если покупатель промолчит
  const topic = await one(C, 'SELECT thread_id FROM topics WHERE user_id = ? AND district = ?', user.id, order.district);
  if (topic) {
    await groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: topic.thread_id, text: ASK_NOTE },
      'relay', `${user.id}:${sent.id}`);
  }
  return 'asked';
}

// «🙋 Беру» и «↩️ Вернуть в работу»: тема-чат с покупателем создаётся сразу (если её ещё нет) — в ней карточка брони,
// а в «Бронях» у карточки кнопка «💬 Открыть чат». Тема с прошлых броней получает карточку этой брони.
// Возвращает номер темы или null.
async function openChat(C, order, group) {
  const user = await getUser(C, order.user_id);
  if (!user) return null;
  try {
    const had = await one(C, 'SELECT thread_id FROM topics WHERE user_id = ? AND district = ?', user.id, group.district);
    const thread = await ensureTopic(C, user, group); // новая тема сама получает карточки открытых броней
    if (had && !order.topic_msg) await cardToTopic(C, order, group, user, thread);
    return thread;
  } catch (e) { console.log(String(e)); return null; }
}

// Отмена и возврат в работу: сообщаем покупателю (к отмене — кнопка магазина, чтобы оформить заново)
async function notifyBuyer(C, order, group, key) {
  const user = await getUser(C, order.user_id);
  const L = T[langOf(user && user.lang)];
  return tellBuyer(C, user, { text: fill(L[key], { n: orderNo(order.id) }), reply_markup: key === 'cancelled' ? shopButton(C, L) : undefined }, group.chat_id);
}

// Пишем покупателю от имени бота и запоминаем сообщение — оно удалится вместе с перепиской.
// Возвращает { id } или { why }: 'banned' — заблокирован у нас, 'blocked' — заблокировал бота, 'failed' — другая ошибка.
async function tellBuyer(C, user, payload, groupChat) {
  if (!user || isBanned(user)) return { why: 'banned' };
  const r = await tg(C, 'sendMessage', { chat_id: user.id, parse_mode: 'HTML', protect_content: true, ...payload });
  if (!r.ok) {
    if (r.error_code === 403) await run(C, 'UPDATE users SET blocked = 1 WHERE id = ?', user.id);
    return { why: r.error_code === 403 ? 'blocked' : 'failed' };
  }
  await track(C, user.id, r.result.message_id, groupChat, null); // ответ покупателя на это сообщение уйдёт в ту же группу
  await touchOrder(C, user.id);
  return { id: r.result.message_id };
}

/* ── Брони из магазина ── */
function cleanOrder(C, o) {
  if (!o || typeof o !== 'object') return null;
  const district = districtOf(C, o.district);
  if (!district || !Array.isArray(o.items) || !o.items.length || o.items.length > 60) return null;
  const items = [];
  for (const it of o.items) {
    const qty = Math.round(Number(it && it.qty));
    const price = Number(it && it.price);
    if (!(qty >= 1 && qty <= 99) || !(price >= 0 && price < 100000)) return null;
    items.push({ id: Number(it.id) || 0, brand: String(it.brand || '').slice(0, 60), flavor: String(it.flavor || '').slice(0, 80), qty, price });
  }
  const total = items.reduce((s, i) => s + i.qty * i.price, 0);
  const saved = Math.max(0, Number(o.saved) || 0);
  return { district, items, total, saved: saved < 100000 ? saved : 0, comment: String(o.comment || '').trim().slice(0, 500) };
}

function orderCard(C, order, user) {
  const items = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
  const st = STATUS[order.status];
  const state = order.status === 'new' ? `${st.icon} ${st.label}`
    : `${st.icon} ${st.label}${order.staff ? ` · ${esc(order.staff)}` : ''} · ${hhmm(C, order.updated_at || C.now)}`;
  return [
    `${st.icon} <b>Бронь №${orderNo(order.id)}</b> · ${hhmm(C, order.created_at)}`,
    `👤 ${user.username ? `@${esc(user.username)} · ` : ''}${esc(user.name || 'Без имени')}`,
    `📍 ${esc(order.district)}`,
    '',
    ...items.map((i) => `• ${esc(i.brand)} — ${esc(i.flavor)} × ${i.qty} — ${money(i.price * i.qty)}`),
    '',
    `💰 <b>${money(order.total)}</b>${order.saved ? ` (скидка −${money(order.saved)})` : ''} · ${items.reduce((s, i) => s + i.qty, 0)} шт.`,
    order.comment ? `💬 «${esc(order.comment)}»` : null,
    '',
    `Статус: ${state}`,
  ].filter((l) => l !== null).join('\n');
}

function topicLink(group, thread) {
  const id = String(group.chat_id).replace(/^-100/, '');
  return `https://t.me/c/${id}/${thread}`;
}

// «✅ Выдан» и «❌ Отмена» — только у взятой брони: у новой одна кнопка «🙋 Беру»
function orderButtons(order, group, thread) {
  const b = (t, a) => ({ text: t, callback_data: `o:${order.id}:${a}` });
  const row = order.status === 'new' ? [b('🙋 Беру', 'take')]
    : order.status === 'taken' ? [b('✅ Выдан', 'done'), b('❌ Отмена', 'cancel')]
      : [b('↩️ Вернуть в работу', 'reopen')];
  const rows = [row];
  if (thread) {
    const chat = { text: '💬 Открыть чат', url: topicLink(group, thread) };
    if (row.length > 1) rows.push([chat]); else row.push(chat); // три кнопки в ряд на телефоне не помещаются
  }
  return { inline_keyboard: rows };
}

async function apiOrder(C, body) {
  const from = await verifyInitData(C, body.initData);
  if (!from || !from.id) return { ok: false, error: 'auth' };
  const o = cleanOrder(C, body.order);
  if (!o) return { ok: false, error: 'bad' };
  const user = await upsertUser(C, from, { district: o.district });
  if (isBanned(user) || (!isAllowed(user) && langBlocked(C, from.language_code))) {
    await noteDenied(C, user, 'в магазин');
    return { ok: false, error: 'denied' };
  }
  const group = await getGroup(C, o.district);
  if (!group) return { ok: false, error: 'noGroup' };
  const recent = await one(C, 'SELECT created_at FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 1', user.id);
  if (recent && C.now - recent.created_at < ORDER_GAP_MS) return { ok: false, error: 'tooFast' };

  const ins = await one(C, `INSERT INTO orders (user_id, district, items, total, saved, comment, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?) RETURNING *`, user.id, o.district, JSON.stringify(o.items), o.total, o.saved, o.comment, C.now, C.now);
  // Бронь приходит только карточкой в «📋 Брони» с кнопкой «🙋 Беру». Тему покупателя она не трогает
  // (не создаёт, не переименовывает, карточку туда не кладёт) — всё это делает «🙋 Беру».
  const sent = await cardToOrders(C, ins, group, user, null);
  if (!sent.ok) { // группа недоступна — бронь не сохраняем, магазин отправит её старым способом
    console.log(`бронь не доставлена в группу: ${sent.description}`);
    await run(C, 'DELETE FROM orders WHERE id = ?', ins.id);
    return { ok: false, error: 'group' };
  }
  await C.db.batch(o.items.map((i) => C.db.prepare('INSERT INTO order_items (order_id, product_id, brand, flavor, qty, price) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ins.id, i.id, i.brand, i.flavor, i.qty, i.price)));
  const dm = await confirmOrder(C, ins, user);
  await touch(C, user.id);
  const me = await botUser(C);
  return { ok: true, number: orderNo(ins.id), dm, bot: me.username || null };
}

// Подтверждение покупателю. Если он ещё не запускал бота — придёт, когда нажмёт «Start» (ссылка ?start=o№)
async function confirmOrder(C, order, user) {
  if (order.confirmed) return true;
  const L = T[langOf(user.lang)];
  const items = typeof order.items === 'string' ? JSON.parse(order.items) : order.items;
  const r = await tg(C, 'sendMessage', {
    chat_id: user.id, parse_mode: 'HTML', protect_content: true,
    text: [
      fill(L.accepted, { n: orderNo(order.id) }),
      '',
      ...items.map((i) => `• ${esc(i.brand)} — ${esc(i.flavor)} × ${i.qty}`),
      '',
      fill(L.total, { t: money(order.total) }),
      `📍 ${esc(order.district)}`,
      '',
      L.after,
    ].join('\n'),
  });
  if (!r.ok) return false;
  await track(C, user.id, r.result.message_id);
  await run(C, 'UPDATE orders SET confirmed = 1 WHERE id = ?', order.id);
  return true;
}

// Магазин сообщает, кто открыл магазин и какой выбран район
async function apiHello(C, body) {
  const from = await verifyInitData(C, body.initData);
  if (!from || !from.id) return { ok: false, error: 'auth' };
  await upsertUser(C, from, { district: body.district });
  const me = await botUser(C);
  return { ok: true, bot: me.username || null };
}

// Магазин показал «Доступ закрыт» и спрашивает: не пустил ли владелец этого человека кнопкой «✅ Пустить».
// Если нет — сообщаем в ветку поддержки (не чаще раза в неделю на человека): владелец сможет пустить его одной кнопкой.
async function apiAccess(C, body) {
  const from = await verifyInitData(C, body.initData);
  if (!from || !from.id) return { ok: false, error: 'auth' };
  const user = await upsertUser(C, from);
  const allowed = !user.banned && isAllowed(user);
  if (!allowed) await noteDenied(C, user, 'в магазин');
  return { ok: true, allowed };
}

/* ── Подписчики из Google-таблицы ── */
// Таблица передаёт свой лист «Подписчики» (кнопка в меню таблицы и сторож раз в час), чтобы сообщение
// из ветки «📢 СООБЩЕНИЕ ВСЕМ УЧАСТНИКАМ!» дошло и до тех, кто открывал магазин или писал боту
// до подключения этого сервера. Запрос подписан токеном бота — чужой не пройдёт.
// Тех, кого бот уже знает, не переписываем: берём только блокировку из таблицы и язык, если его не было.
const SUBS_MAX = 1000; // человек за один запрос (таблица шлёт порциями по 500)
async function apiSubs(C, raw) {
  let body;
  try { body = JSON.parse(raw); } catch { return { ok: false, error: 'bad' }; }
  const ts = Number(body.ts), subs = String(body.subs || '');
  if (!ts || Math.abs(C.now / 1000 - ts) > 600) return { ok: false, error: 'time' };
  if (!sameText(hex(await hmac(C.env.BOT_TOKEN, `subs\n${ts}\n${subs}`)), String(body.sig || ''))) return { ok: false, error: 'sig' };
  let list;
  try { list = JSON.parse(subs); } catch { return { ok: false, error: 'bad' }; }
  if (!Array.isArray(list) || list.length > SUBS_MAX) return { ok: false, error: 'bad' };
  const time = (v) => (Number(v) > 0 && Number(v) <= C.now ? Math.floor(Number(v)) : C.now);
  const rows = list.filter((x) => x && /^\d{1,16}$/.test(String(x.id).trim())).map((x) => ({
    id: Number(String(x.id).trim()), u: String(x.username || '').trim().replace(/^@/, '').slice(0, 64) || null,
    n: String(x.name || '').trim().slice(0, 100), l: String(x.lang || '').trim().slice(0, 16), b: x.banned ? 1 : 0,
    f: time(x.first), s: time(x.seen || x.first),
  }));
  const before = (await one(C, 'SELECT COUNT(*) AS n FROM users')).n;
  if (rows.length) {
    await run(C, `INSERT INTO users (id, username, name, lang, sheet_banned, first_seen, last_seen)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.u'), json_extract(value, '$.n'), json_extract(value, '$.l'),
        json_extract(value, '$.b'), json_extract(value, '$.f'), json_extract(value, '$.s') FROM json_each(?) WHERE true
      ON CONFLICT(id) DO UPDATE SET sheet_banned = excluded.sheet_banned, lang = COALESCE(NULLIF(users.lang, ''), excluded.lang)
      WHERE COALESCE(users.sheet_banned, 0) <> excluded.sheet_banned OR (COALESCE(users.lang, '') = '' AND excluded.lang <> '')`,
    JSON.stringify(rows));
  }
  const [where, args] = audience(C);
  const after = await one(C, `SELECT COUNT(*) AS n, (SELECT COUNT(*) FROM users WHERE ${where}) AS reach FROM users`, ...args);
  return { ok: true, got: rows.length, added: after.n - before, total: after.n, reach: after.reach };
}

/* ── Статистика ── */
async function sendStats(C, m, group, args) {
  const allDistricts = /^(all|все|всё)$/i.test(args) && C.cfg.owners.includes(m.from && m.from.id);
  const where = allDistricts ? '' : 'AND o.district = ?';
  const bind = allDistricts ? [] : [group.district];
  const d7 = C.now - 7 * 86400e3; const d30 = C.now - 30 * 86400e3;
  const rows = await all(C, `SELECT i.brand, i.flavor,
      SUM(CASE WHEN o.updated_at >= ${d7} THEN i.qty ELSE 0 END) AS q7,
      SUM(CASE WHEN o.updated_at >= ${d30} THEN i.qty ELSE 0 END) AS q30,
      SUM(i.qty) AS qall,
      COUNT(DISTINCT CASE WHEN o.updated_at >= ${d30} THEN o.id END) AS n30,
      COUNT(DISTINCT o.user_id) AS buyers,
      SUM(i.qty * i.price) AS revenue,
      MAX(o.updated_at) AS last
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.status = 'done' ${where}
    GROUP BY i.brand, i.flavor ORDER BY q30 DESC, q7 DESC, qall DESC`, ...bind);
  const tot = await one(C, `SELECT
      COUNT(CASE WHEN o.updated_at >= ${d7} THEN 1 END) AS n7, SUM(CASE WHEN o.updated_at >= ${d7} THEN o.total ELSE 0 END) AS s7,
      COUNT(CASE WHEN o.updated_at >= ${d30} THEN 1 END) AS n30, SUM(CASE WHEN o.updated_at >= ${d30} THEN o.total ELSE 0 END) AS s30
    FROM orders o WHERE o.status = 'done' ${where}`, ...bind);
  const title = allDistricts ? 'все районы' : group.district;
  const q = (n) => Number(n || 0);
  const ago = (ms) => {
    const h = (C.now - ms) / 3600e3;
    return h < 1 ? 'меньше часа назад' : h < 48 ? `${Math.round(h)} ч назад` : `${Math.round(h / 24)} дн назад`;
  };
  const lines = [
    `📊 <b>Вкусы · ${esc(title)}</b> (только выданные брони)`,
    `7 дней: броней ${q(tot.n7)} · ${money(q(tot.s7))}`,
    `30 дней: броней ${q(tot.n30)} · ${money(q(tot.s30))}`,
    '',
  ];
  if (!rows.length) lines.push('Пока нет выданных броней.');
  rows.slice(0, 15).forEach((r, i) => {
    const every = q(r.n30) ? ` · раз в ${(30 / q(r.n30)).toFixed(1).replace('.', ',')} дн` : '';
    lines.push(`${i + 1}. ${esc(r.brand)} — ${esc(r.flavor)}: <b>${q(r.q30)}</b> шт за 30 дн (7 дн: ${q(r.q7)})${every} · ${ago(r.last)}`);
  });
  if (rows.length > 15) lines.push(`…и ещё ${rows.length - 15} — в файле`);
  await reply(C, m, lines.join('\n'));
  if (!rows.length) return;
  const csv = toCsv([
    ['Бренд', 'Вкус', 'Шт за 7 дней', 'Шт за 30 дней', 'Шт всего', 'Броней за 30 дней', 'Покупка раз в N дней', 'Покупателей', 'Выручка, zł', 'Последняя продажа'],
    ...rows.map((r) => [r.brand, r.flavor, q(r.q7), q(r.q30), q(r.qall), q(r.n30),
      q(r.n30) ? (30 / q(r.n30)).toFixed(1).replace('.', ',') : '', q(r.buyers), Math.round(q(r.revenue)), dateTime(C, r.last)]),
  ]);
  await tgFile(C, 'sendDocument', { chat_id: m.chat.id, message_thread_id: m.is_topic_message ? m.message_thread_id : undefined },
    { field: 'document', name: `vkusy_${fileSafe(title)}_${new Date(C.now).toISOString().slice(0, 10)}.csv`, type: 'text/csv', content: csv });
}

async function sendClients(C, m, group) {
  // покупатели района: кто писал (есть тема) или бронировал (тема появляется, только когда покупатель напишет)
  const rows = await all(C, `SELECT u.*, COUNT(o.id) AS orders, SUM(o.total) AS spent, MAX(o.updated_at) AS last_order
    FROM users u LEFT JOIN orders o ON o.user_id = u.id AND o.status = 'done' AND o.district = ?
    WHERE u.id IN (SELECT user_id FROM topics WHERE district = ? UNION SELECT user_id FROM orders WHERE district = ?)
    GROUP BY u.id ORDER BY last_order DESC, u.last_seen DESC`, group.district, group.district, group.district);
  if (!rows.length) return reply(C, m, 'Пока нет покупателей.');
  const csv = toCsv([
    ['ID', 'Ник', 'Имя', 'Язык', 'Выданных броней', 'Сумма, zł', 'Последняя бронь', 'Первый вход', 'Последний вход', 'Статус'],
    ...rows.map((u) => [u.id, u.username ? `@${u.username}` : '', u.name, u.lang, u.orders, Math.round(u.spent || 0),
      u.last_order ? dateTime(C, u.last_order) : '', dateTime(C, u.first_seen), dateTime(C, u.last_seen),
      isBanned(u) ? 'заблокирован' : u.blocked ? 'заблокировал бота' : 'активен']),
  ]);
  await tgFile(C, 'sendDocument', { chat_id: m.chat.id, message_thread_id: m.is_topic_message ? m.message_thread_id : undefined,
    caption: `👥 Покупатели · ${group.district}: ${rows.length}` },
  { field: 'document', name: `pokupateli_${fileSafe(group.district)}.csv`, type: 'text/csv', content: csv });
}

function toCsv(rows) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // чтобы таблица не приняла текст за формулу
    return /[";\n,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return toCsv.bom + rows.map((r) => r.map(cell).join(';')).join('\r\n');
}
toCsv.bom = '﻿';
const fileSafe = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/[^\w-]+/g, '_').toLowerCase();

/* ── По расписанию (каждую минуту) ──────────────────────────────────────── */
// Удаляем переписку у покупателей, которые молчат дольше CLEAN_HOURS
// Пока у покупателя есть невыданная бронь, переписку по таймеру не трогаем — её удалит кнопка «✅ Выдан».
// Сообщения старше 44 ч удаляются в любом случае: позже Telegram удалить их уже не даст.
const OPEN_ORDERS = "SELECT user_id FROM orders WHERE status IN ('new', 'taken') AND user_id IS NOT NULL";

async function deleteInChat(C, userId, ids) {
  for (let i = 0; i < ids.length; i += 100) {
    const r = await tg(C, 'deleteMessages', { chat_id: userId, message_ids: ids.slice(i, i + 100) });
    if (!r.ok && r.error_code === 403) { await run(C, 'UPDATE users SET blocked = 1 WHERE id = ?', userId); return; }
  }
}

async function cleanChats(C) {
  const idle = C.now - C.cfg.cleanH * 3600e3;
  const hard = C.now - HARD_DELETE_H * 3600e3;
  const dead = C.now - DEAD_H * 3600e3;
  // пора удалять: сообщению больше 44 ч, или покупатель молчит дольше CLEAN_HOURS и невыданных броней у него нет
  const due = (m, u) => `(${m}.at < ? OR (${u}.last_activity < ? AND ${u}.id NOT IN (${OPEN_ORDERS})))`;
  const rows = await all(C, `SELECT m.user_id, m.user_msg FROM msgs m JOIN users u ON u.id = m.user_id
    WHERE m.at > ? AND ${due('m', 'u')}
      AND m.user_id IN (SELECT DISTINCT m2.user_id FROM msgs m2 JOIN users u2 ON u2.id = m2.user_id
        WHERE m2.at > ? AND ${due('m2', 'u2')} LIMIT 25)
    ORDER BY m.user_id, m.user_msg LIMIT 2000`, dead, hard, idle, dead, hard, idle);
  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, []);
    byUser.get(r.user_id).push(r.user_msg);
  }
  for (const [userId, ids] of byUser) await deleteInChat(C, userId, ids);
  if (byUser.size) {
    const stmts = [];
    for (const [userId, ids] of byUser) {
      stmts.push(C.db.prepare(`DELETE FROM msgs WHERE user_id = ? AND user_msg IN (${ids.map(() => '?').join(',')})`).bind(userId, ...ids));
    }
    stmts.push(C.db.prepare(`DELETE FROM pending WHERE user_id IN (${[...byUser.keys()].map(() => '?').join(',')})`).bind(...byUser.keys()));
    await C.db.batch(stmts);
  }
  await run(C, 'DELETE FROM msgs WHERE at < ?', dead);
}

// «✅ Выдан»: удаляем у покупателя всю переписку с ботом, которую Telegram ещё даёт удалить (моложе 48 ч)
async function wipeChat(C, userId) {
  const rows = await all(C, 'SELECT user_msg FROM msgs WHERE user_id = ? AND at > ? ORDER BY user_msg', userId, C.now - DEAD_H * 3600e3);
  await deleteInChat(C, userId, rows.map((r) => r.user_msg));
  await C.db.batch([
    C.db.prepare('DELETE FROM msgs WHERE user_id = ?').bind(userId),
    C.db.prepare('DELETE FROM pending WHERE user_id = ?').bind(userId),
  ]);
  return rows.length;
}

const dur = (min) => (min % 60 ? `${min} мин` : `${min / 60} ч`);

// Покупатель не ответил боту за ANSWER_REMIND_MIN минут — один раз спрашиваем, актуальна ли бронь
// (с кнопкой «❌ Отменить бронь»), и сообщаем менеджерам в «Брони»
async function nudgeBuyers(C) {
  if (!C.cfg.answerMin) return;
  const rows = await all(C, `SELECT * FROM orders WHERE status = 'taken' AND asked_at IS NOT NULL AND asked_at < ?
    AND answered_at IS NULL AND nudged_at IS NULL LIMIT 10`, C.now - C.cfg.answerMin * 60e3);
  for (const o of rows) {
    await run(C, 'UPDATE orders SET nudged_at = ? WHERE id = ?', C.now, o.id); // только один раз, даже если не дошло
    const group = await getGroup(C, o.district);
    if (!group) continue;
    const user = await getUser(C, o.user_id);
    const L = T[langOf(user && user.lang)];
    const sent = await tellBuyer(C, user, { text: fill(L.nudge, { n: orderNo(o.id) }),
      reply_markup: { inline_keyboard: [[{ text: L.cancelBtn, callback_data: `x:${o.id}` }]] } }, group.chat_id);
    const what = sent.id ? 'бот напомнил ему' : sent.why === 'blocked' ? 'напомнить не получилось: он заблокировал бота' : null;
    if (!what) continue;
    await groupSend(C, group.chat_id, 'sendMessage', {
      chat_id: group.chat_id, message_thread_id: group.orders_thread, parse_mode: 'HTML',
      text: `⏰ Бронь <b>№${orderNo(o.id)}</b>: покупатель не ответил боту за ${dur(C.cfg.answerMin)} — ${what}.`,
      reply_parameters: o.card_msg ? { message_id: o.card_msg, allow_sending_without_reply: true } : undefined,
    });
  }
}

// Напоминание: новую бронь никто не взял
async function remindOrders(C) {
  const rows = await all(C, `SELECT o.*, g.chat_id, g.orders_thread FROM orders o JOIN groups g ON g.district = o.district
    WHERE o.status = 'new' AND o.reminded = 0 AND o.created_at < ? LIMIT 10`, C.now - C.cfg.remindMin * 60e3);
  for (const o of rows) {
    await groupSend(C, o.chat_id, 'sendMessage', {
      chat_id: o.chat_id, message_thread_id: o.orders_thread, parse_mode: 'HTML',
      text: `⏰ Бронь <b>№${orderNo(o.id)}</b> ждёт уже ${Math.round((C.now - o.created_at) / 60e3)} мин — никто не взял.`,
      reply_parameters: o.card_msg ? { message_id: o.card_msg, allow_sending_without_reply: true } : undefined,
    });
    await run(C, 'UPDATE orders SET reminded = 1 WHERE id = ?', o.id);
  }
}

/* ── Удаление тестовых броней (разово, по записи в базе) ───────────────── */
// В meta записывают purge = {"upto": N}. Ближайший запуск по расписанию удаляет брони с id ≤ N: из базы (а значит,
// из /stats и /clients), их карточки — из «📋 Броней», ветки их покупателей — из групп, переписку — у покупателей.
// Покупателя, у которого есть бронь новее, не трогаем. Если удалено всё — нумерация снова начнётся с №1001.
// Отчёт остаётся в meta purge (поле done).
async function purgeOrders(C) {
  const raw = await getMeta(C, 'purge');
  let job = null;
  try { job = JSON.parse(raw); } catch (e) { /* нет задания */ }
  if (!job || job.done || !(job.upto > 0) || (job.at && C.now - job.at < 10 * 60e3)) return;
  const claim = await run(C, "UPDATE meta SET v = ? WHERE k = 'purge' AND v = ?", JSON.stringify({ ...job, at: C.now }), raw);
  if (!claim.meta || !claim.meta.changes) return; // задание уже взял другой запуск
  const orders = await all(C, 'SELECT id, user_id, district, card_msg, topic_msg FROM orders WHERE id <= ?', job.upto);
  const newer = new Set((await all(C, 'SELECT DISTINCT user_id, district FROM orders WHERE id > ?', job.upto)).map((o) => `${o.user_id}:${o.district}`));
  const report = { upto: job.upto, orders: orders.length, cards: {}, topics: {}, wiped: 0 };
  let clean = true;
  const drop = async (chatId, ids) => {
    for (let i = 0; i < ids.length; i += 100) {
      const r = await tg(C, 'deleteMessages', { chat_id: chatId, message_ids: ids.slice(i, i + 100) });
      if (!r.ok) return r.description || 'ошибка';
    }
    return ids.length;
  };
  for (const g of await all(C, 'SELECT * FROM groups')) {
    const mine = orders.filter((o) => o.district === g.district);
    const cards = mine.map((o) => o.card_msg).filter(Boolean);
    if (cards.length) {
      report.cards[g.district] = await drop(g.chat_id, cards);
      if (typeof report.cards[g.district] !== 'number') clean = false;
    }
    for (const userId of new Set(mine.map((o) => o.user_id))) {
      if (newer.has(`${userId}:${g.district}`)) continue;
      const t = await one(C, 'SELECT thread_id FROM topics WHERE user_id = ? AND district = ?', userId, g.district);
      if (!t) continue;
      const r = await tg(C, 'deleteForumTopic', { chat_id: g.chat_id, message_thread_id: t.thread_id });
      // «ветки нет» — проверяем, правда ли её уже удалили (а не Telegram отказал по-другому)
      const gone = !r.ok && TOPIC_GONE.test(r.description || '') && !(await topicExists(C, g.chat_id, t.thread_id));
      if (r.ok || gone) {
        await run(C, 'DELETE FROM topics WHERE user_id = ? AND district = ?', userId, g.district);
        report.topics[`${g.district}:${t.thread_id}`] = r.ok ? 'удалена' : 'её уже не было';
      } else { // ветку удалить не дали (нужно право «Удаление сообщений») — убираем хотя бы карточки с кнопками
        await drop(g.chat_id, mine.filter((o) => o.user_id === userId && o.topic_msg).map((o) => o.topic_msg));
        report.topics[`${g.district}:${t.thread_id}`] = r.description || 'ошибка';
        clean = false;
      }
    }
  }
  for (const userId of new Set(orders.map((o) => o.user_id))) {
    if (![...newer].some((k) => k.startsWith(`${userId}:`))) report.wiped += await wipeChat(C, userId);
  }
  await C.db.batch([
    C.db.prepare('DELETE FROM order_items WHERE order_id <= ?').bind(job.upto),
    C.db.prepare('DELETE FROM orders WHERE id <= ?').bind(job.upto),
    C.db.prepare("DELETE FROM outbox WHERE kind = 'card' AND CAST(ref AS INTEGER) <= ?").bind(job.upto),
  ]);
  // броней не осталось и в группах от них ничего нет — следующая бронь снова будет №1001
  if (clean && !(await one(C, 'SELECT COUNT(*) AS n FROM orders')).n) {
    try { await run(C, "DELETE FROM sqlite_sequence WHERE name = 'orders'"); report.numbering = `с №${orderNo(1)}`; } catch (e) { report.numbering = String(e); }
  }
  await setMeta(C, 'purge', JSON.stringify({ ...report, done: C.now }));
}

// Есть ли ветка в группе. Просим убрать у ветки значок-эмодзи (у веток, которые создаёт бот, его нет — ничего
// не меняется), и Telegram отвечает: «не изменилось» — ветка есть, «нет такой» — удалена.
// Правка совсем без изменений не годится: на неё Telegram отвечает «готово», даже не проверяя ветку.
async function topicExists(C, chatId, thread) {
  const r = await tg(C, 'editForumTopic', { chat_id: chatId, message_thread_id: thread, icon_custom_emoji_id: '' }, 0);
  return r.ok || !TOPIC_GONE.test(r.description || '');
}

// Проверка веток (разово, по записи в базе): meta topiccheck = {"topics": [[chat_id, thread], …]}.
// Ответ — в том же meta: есть ли каждая ветка и какие права у бота в этих группах.
async function checkTopics(C) {
  const raw = await getMeta(C, 'topiccheck');
  let job = null;
  try { job = JSON.parse(raw); } catch (e) { /* нет задания */ }
  if (!job || job.done || !Array.isArray(job.topics)) return;
  const claim = await run(C, "UPDATE meta SET v = ? WHERE k = 'topiccheck' AND v = ?", JSON.stringify({ ...job, done: C.now }), raw);
  if (!claim.meta || !claim.meta.changes) return;
  const out = {};
  for (const [chat, thread] of job.topics.slice(0, 20)) out[`${chat}:${thread}`] = (await topicExists(C, chat, thread)) ? 'есть' : 'нет';
  const me = await botUser(C);
  for (const chat of new Set(job.topics.slice(0, 20).map(([c]) => c))) {
    const m = await tg(C, 'getChatMember', { chat_id: chat, user_id: me.id });
    out[`права ${chat}`] = m.ok ? `${m.result.status}; удалять сообщения: ${m.result.can_delete_messages ? 'да' : 'нет'}; темы: ${m.result.can_manage_topics ? 'да' : 'нет'}` : m.description;
  }
  await setMeta(C, 'topiccheck', JSON.stringify({ ...job, done: C.now, out }));
}

/* ── Сообщение всем: ветка «📢 СООБЩЕНИЕ ВСЕМ УЧАСТНИКАМ!» ──────────────── */
// Что администратор напишет в эту ветку (в группе любого района), бот копией отправляет всем, кто пользуется ботом.
// Отправка идёт порциями (у бесплатного Cloudflare не больше 50 запросов за запуск): первая — сразу, дальше — раз в минуту.
const BCAST_TOPIC = '📢 СООБЩЕНИЕ ВСЕМ УЧАСТНИКАМ!';
const BCAST_CHUNK = 25;      // скольким покупателям за один запуск
const CALLS_LIMIT = 42;      // запросов к Telegram и базе за запуск — с запасом до лимита Cloudflare (50)
const BCAST_UNDO_H = 47;     // «🗑 Удалить у всех» — пока Telegram даёт удалять (48 часов)
const ALBUM_WAIT_MS = 5000;  // альбом приходит отдельными сообщениями — ждём, пока придут все части
const BCAST_MEMO = [
  '📢 <b>Сообщение всем участникам</b>',
  '',
  'Что администратор напишет в эту ветку, бот отправит всем, кто пользуется ботом, — покупателям всех районов. Можно текст, фото, видео, альбом, голосовое.',
  '',
  '• Сообщение, которое начинается с «!», не отправляется — заметка для своих.',
  '• Под каждой рассылкой бот покажет, сколько человек её получили. Отправили по ошибке — кнопка «🗑 Удалить у всех» (Telegram даёт удалить в течение 48 часов).',
].join('\n');

// Кому уходит: все пользователи бота, кроме заблокированных у нас, заблокировавших бота и с закрытым языком Telegram
function audience(C) {
  // свои люди (кнопка «✅ Пустить», ALLOW_USERS) получают рассылку с любым языком и даже если заблокированы в таблице
  const marks = C.cfg.allow.map(() => '?').join(', ');
  const own = `(COALESCE(allowed, 0) = 1${C.cfg.allow.length ? ` OR CAST(id AS TEXT) IN (${marks}) OR lower(COALESCE(username, '')) IN (${marks})` : ''})`;
  const ownArgs = [...C.cfg.allow, ...C.cfg.allow];
  const where = ['COALESCE(blocked, 0) = 0', 'COALESCE(banned, 0) = 0', `(COALESCE(sheet_banned, 0) = 0 OR ${own})`];
  const args = [...ownArgs];
  if (C.cfg.langs.length) {
    where.push(`(COALESCE(lang, '') = '' OR ${C.cfg.langs.map(() => '(lower(lang) = ? OR lower(lang) LIKE ?)').join(' OR ')} OR ${own})`);
    for (const l of C.cfg.langs) args.push(l, `${l}-%`);
    args.push(...ownArgs);
  }
  return [where.join(' AND '), args];
}

function bcastReport(job) {
  const total = Math.max(job.total || 0, (job.sent || 0) + (job.failed || 0));
  const lost = job.failed ? `\nНе доставлено: ${job.failed} — заблокировали бота или ни разу его не запускали.` : '';
  if (job.status === 'gone') return `🗑 Рассылка удалена у покупателей (${job.deleted}).`;
  if (job.status === 'del') return `🗑 Удаляю рассылку у покупателей… ${job.deleted} из ${job.sent}`;
  if (job.status === 'stop') return `⚠️ Сообщение удалили из ветки — рассылка остановлена. Успели получить: ${job.sent}.${lost}`;
  if (job.status === 'done') return `📢 Отправлено всем, кто пользуется ботом: <b>${job.sent}</b> из ${total}.${lost}`;
  return `📢 Отправляю всем, кто пользуется ботом… ${job.sent} из ${total}`;
}
const bcastButtons = (job) => ({
  inline_keyboard: ['send', 'done', 'stop'].includes(job.status) ? [[{ text: '🗑 Удалить у всех', callback_data: `b:${job.id}:del` }]] : [],
});
const bcastShow = (C, job) => job.report_msg && tg(C, 'editMessageText', { chat_id: job.chat_id, message_id: job.report_msg,
  parse_mode: 'HTML', text: bcastReport(job), reply_markup: bcastButtons(job) });

// Администратор написал в ветку рассылки
async function bcastFromGroup(C, m, group) {
  if ((m.text || m.caption || '').trimStart().startsWith('!')) return; // заметка для своих
  if (!(await isStaff(C, m.chat.id, m))) return reply(C, m, '⛔ Отправлять всем могут только администраторы этой группы.');
  // части альбома (один media_group_id) собираются в одну рассылку
  const job = await one(C, `INSERT INTO bcasts (chat_id, album, msg_ids, staff, status, created_at, updated_at)
    VALUES (?, ?, json_array(?), ?, 'send', ?, ?)
    ON CONFLICT(chat_id, album) DO UPDATE SET msg_ids = json_insert(bcasts.msg_ids, '$[#]', ?)
    RETURNING *, json_array_length(msg_ids) AS parts`,
  m.chat.id, m.media_group_id || null, m.message_id, staffName(m), C.now, C.now, m.message_id);
  if (!job || job.parts > 1) return;
  const [where, args] = audience(C);
  job.total = (await one(C, `SELECT COUNT(*) AS n FROM users WHERE ${where}`, ...args)).n;
  const rep = await tg(C, 'sendMessage', { chat_id: m.chat.id, message_thread_id: m.message_thread_id, parse_mode: 'HTML',
    text: bcastReport(job), reply_markup: bcastButtons(job), reply_parameters: { message_id: m.message_id, allow_sending_without_reply: true } });
  await run(C, 'UPDATE bcasts SET total = ?, report_msg = ? WHERE id = ?', job.total, rep.ok ? rep.result.message_id : null, job.id);
  if (!m.media_group_id) await runBcasts(C); // одно сообщение — начинаем сразу, альбом — через минуту, когда придут все части
}

// Порция работы по самой старой незаконченной рассылке (или её удалению). Аренда (lease) не даёт двум запускам
// отправить одно и то же дважды.
async function runBcasts(C) {
  const room = Math.min(BCAST_CHUNK, CALLS_LIMIT - (C.calls || 0) - 8); // 8 — на запись итогов порции
  if (room <= 0) return;
  const job = await one(C, `UPDATE bcasts SET lease = ? WHERE id = (SELECT id FROM bcasts WHERE status IN ('send', 'del')
      AND (album IS NULL OR created_at < ?) AND (lease IS NULL OR lease < ?) ORDER BY id LIMIT 1)
    AND (lease IS NULL OR lease < ?) RETURNING *`, C.now + 120e3, C.now - ALBUM_WAIT_MS, C.now, C.now);
  if (!job) return;
  try {
    if (job.status === 'send') await sendBcast(C, job, room); else await unsendBcast(C, job, room);
  } finally {
    await run(C, 'UPDATE bcasts SET lease = NULL WHERE id = ?', job.id);
  }
}

async function sendBcast(C, job, room) {
  const [where, args] = audience(C);
  const users = await all(C, `SELECT id FROM users WHERE id > ? AND ${where} ORDER BY id LIMIT ?`, job.last_user, ...args, room);
  const ids = JSON.parse(job.msg_ids).map(Number).sort((a, b) => a - b);
  const got = [], blocked = [];
  let last = job.last_user, failed = 0, paused = false, gone = false;
  for (const u of users) {
    const r = await tg(C, 'copyMessages', { chat_id: u.id, from_chat_id: job.chat_id, message_ids: ids, protect_content: true });
    if (!r.ok && r.parameters && r.parameters.retry_after) { paused = true; break; } // Telegram просит подождать — дальше через минуту
    if ((r.ok && !r.result.length) || (!r.ok && /to copy not found|no messages to|MESSAGE_ID_INVALID/i.test(r.description || ''))) {
      gone = true; break; // сообщение удалили из ветки — копировать нечего
    }
    last = u.id;
    if (r.ok) got.push({ u: u.id, m: r.result.map((x) => x.message_id) });
    else { failed++; if (r.error_code === 403) blocked.push(u.id); }
  }
  if (got.length) {
    await run(C, `INSERT OR REPLACE INTO bcast_msgs (bcast_id, user_id, msg_ids)
      SELECT ?, json_extract(value, '$.u'), json_extract(value, '$.m') FROM json_each(?)`, job.id, JSON.stringify(got));
  }
  if (blocked.length) await run(C, 'UPDATE users SET blocked = 1 WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(blocked));
  const status = gone ? 'stop' : !paused && users.length < room ? 'done' : 'send';
  // пока шла порция, могли нажать «🗑 Удалить у всех» — тогда статус не трогаем
  const upd = await one(C, `UPDATE bcasts SET last_user = ?, sent = sent + ?, failed = failed + ?, updated_at = ?,
    status = CASE WHEN status = 'send' THEN ? ELSE status END WHERE id = ? RETURNING *`, last, got.length, failed, C.now, status, job.id);
  if (upd && (got.length || failed || upd.status !== 'send')) await bcastShow(C, upd);
}

async function unsendBcast(C, job, room) {
  const rows = await all(C, 'SELECT user_id, msg_ids FROM bcast_msgs WHERE bcast_id = ? LIMIT ?', job.id, room);
  const done = [];
  let paused = false;
  for (const row of rows) {
    const r = await tg(C, 'deleteMessages', { chat_id: row.user_id, message_ids: JSON.parse(row.msg_ids) });
    if (!r.ok && r.parameters && r.parameters.retry_after) { paused = true; break; }
    done.push(row.user_id); // не вышло (покупатель удалил чат) — больше не пробуем
  }
  if (done.length) {
    await run(C, 'DELETE FROM bcast_msgs WHERE bcast_id = ? AND user_id IN (SELECT value FROM json_each(?))', job.id, JSON.stringify(done));
  }
  const upd = await one(C, 'UPDATE bcasts SET deleted = deleted + ?, updated_at = ?, status = ? WHERE id = ? RETURNING *',
    done.length, C.now, !paused && rows.length < room ? 'gone' : 'del', job.id);
  if (upd) await bcastShow(C, upd);
}

// «🗑 Удалить у всех» под отчётом
async function bcastUndo(C, q, id, answer) {
  const job = await one(C, 'SELECT * FROM bcasts WHERE id = ?', id);
  if (!job || job.chat_id !== q.message.chat.id) return answer('Рассылка не найдена');
  if (!(await isStaff(C, q.message.chat.id, q))) return answer('Только администраторы группы');
  if (job.status === 'del' || job.status === 'gone') return answer('Рассылка уже удаляется');
  if (C.now - job.created_at > BCAST_UNDO_H * 3600e3) {
    await tg(C, 'editMessageReplyMarkup', { chat_id: job.chat_id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
    return answer('Прошло больше 48 часов — Telegram уже не даёт удалить');
  }
  const upd = await one(C, `UPDATE bcasts SET status = 'del', updated_at = ? WHERE id = ? AND status IN ('send', 'done', 'stop') RETURNING *`, C.now, id);
  if (!upd) return answer('Рассылка уже удаляется');
  await answer('🗑 Удаляю у всех…');
  await bcastShow(C, upd);
  await runBcasts(C);
}

// Раз в минуту: ветка рассылки в группах, подключённых раньше; старые записи для удаления; следующая порция рассылки
async function bcastCron(C) {
  for (const g of await all(C, 'SELECT chat_id FROM groups WHERE bcast_thread IS NULL')) {
    const key = `bcast_try:${g.chat_id}`;
    if (C.now - (Number(await getMeta(C, key)) || 0) < 30 * 60e3) continue; // не вышло недавно — пробуем раз в полчаса
    await setMeta(C, key, C.now);
    await makeWorkTopic(C, g.chat_id, 'bcast');
  }
  await run(C, 'DELETE FROM bcast_msgs WHERE bcast_id IN (SELECT id FROM bcasts WHERE created_at < ?)', C.now - 48 * 3600e3);
  await runBcasts(C);
}

/* ── Служба поддержки: ветка «🆘 СЛУЖБА ПОДДЕРЖКИ» ─────────────────────── */
// Покупатель нажимает «🆘 Служба поддержки» под приветствием бота (или /support, или «Написать в поддержку» в магазине —
// это ссылка ?start=support) —
// его сообщения SUPPORT_MIN минут идут не менеджеру района, а в ветку поддержки группы его района. Перед ними бот ставит
// карточку «кто пишет». Администратор отвечает свайпом по сообщению покупателя — ответ уходит покупателю от имени бота.
// Ответ покупателя на сообщение поддержки всегда уходит в поддержку. Сообщение бота о брони (или менеджера в теме
// покупателя) режим поддержки выключает — тогда покупатель отвечает менеджеру.
// Сюда же бот пишет, если кого-то не пустило (закрытый язык Telegram или блокировка в таблице), с кнопкой «✅ Пустить».
const SUPPORT_TOPIC = '🆘 СЛУЖБА ПОДДЕРЖКИ';
const SUPPORT_MIN = 30;       // столько минут после последнего сообщения обычные сообщения покупателя идут в поддержку
const SUPPORT_HEAD_MIN = 15;  // карточку «кто пишет» ставим снова, если между сообщениями писал другой или прошло столько минут
const SUPPORT_KEEP_D = 30;    // через сколько дней забывать, чьё сообщение в ветке (ответить свайпом уже не выйдет)
const DENY_NOTE_D = 7;        // «не пустило» про одного и того же человека — не чаще раза в столько дней
const SUPPORT_MEMO = [
  '🆘 <b>Служба поддержки</b>',
  '',
  'Сюда приходят обращения покупателей: «Написать в поддержку» в магазине, кнопка «🆘 Служба поддержки» в боте или команда /support. Консультанту района (в тему покупателя) они не уходят. Перед сообщениями — карточка: кто пишет, район, брони.',
  '',
  '• Ответить покупателю — свайп влево по его сообщению (или «Ответить») и напишите ответ. Покупатель получит его от бота, вашего имени не увидит. Доставлено — бот ставит 👌.',
  '• Сообщение не ответом и сообщение, которое начинается с «!», покупателю не уходят — это для своих.',
  '• Сюда же бот пишет, если кого-то не пустило в магазин или бота (язык Telegram не из разрешённых или блокировка в таблице). «✅ Пустить» откроет человеку магазин и бота с любым языком — нажать может только владелец.',
].join('\n');

// Раз в минуту: ветка поддержки в группах, подключённых раньше; старые записи ветки
async function supportCron(C) {
  for (const g of await all(C, 'SELECT chat_id FROM groups WHERE support_thread IS NULL')) {
    const key = `support_try:${g.chat_id}`;
    if (C.now - (Number(await getMeta(C, key)) || 0) < 30 * 60e3) continue; // не вышло недавно — пробуем раз в полчаса
    await setMeta(C, key, C.now);
    await makeWorkTopic(C, g.chat_id, 'support');
  }
  await run(C, 'DELETE FROM support WHERE at < ?', C.now - SUPPORT_KEEP_D * 86400e3);
}

const anySupportGroup = (C) => one(C, 'SELECT * FROM groups WHERE support_thread IS NOT NULL ORDER BY rowid LIMIT 1');

// Куда покупатель пишет: в поддержку (режим включён или это ответ на сообщение из поддержки) или менеджеру
async function inSupport(C, user, m) {
  if ((user.support_until || 0) > C.now) return true;
  const rt = m.reply_to_message;
  return Boolean(rt && await one(C, 'SELECT 1 AS x FROM support WHERE user_id = ? AND user_msg = ? LIMIT 1', user.id, rt.message_id));
}

async function enterSupport(C, user) {
  const L = T[langOf(user.lang)];
  await run(C, 'UPDATE users SET support_until = ? WHERE id = ?', C.now + SUPPORT_MIN * 60e3, user.id);
  const r = await tg(C, 'sendMessage', { chat_id: user.id, parse_mode: 'HTML', text: L.support,
    reply_markup: { inline_keyboard: [[{ text: L.supportClose, callback_data: 's:x' }]] } });
  if (r.ok) await track(C, user.id, r.result.message_id);
}

// Сообщение покупателя → ветка поддержки (группа его района; района нет — первая подключённая группа)
async function relaySupport(C, user, m) {
  const rt = m.reply_to_message && await one(C, `SELECT s.group_msg AS reply_msg, g.* FROM support s JOIN groups g ON g.chat_id = s.group_chat
    WHERE s.user_id = ? AND s.user_msg = ? AND g.support_thread IS NOT NULL LIMIT 1`, user.id, m.reply_to_message.message_id);
  let group = rt;
  if (!group) {
    const g = await chatGroup(C, user, m);
    group = g && g.support_thread ? g : await anySupportGroup(C);
  }
  await track(C, user.id, m.message_id);
  if (!group) {
    const n = await tg(C, 'sendMessage', { chat_id: user.id, text: T[langOf(user.lang)].notReady });
    if (n.ok) await track(C, user.id, n.result.message_id);
    return false;
  }
  await run(C, 'UPDATE users SET support_until = ? WHERE id = ?', C.now + SUPPORT_MIN * 60e3, user.id);
  const last = await one(C, 'SELECT user_id, at FROM support WHERE group_chat = ? ORDER BY at DESC LIMIT 1', group.chat_id);
  const head = !last || last.user_id !== user.id || C.now - last.at > SUPPORT_HEAD_MIN * 60e3 ? await supportHead(C, user) : null;
  const send = async (thread) => {
    if (head) {
      const h = await groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: thread, parse_mode: 'HTML', text: head },
        'support', `${group.chat_id}:${user.id}:0`);
      if (!h.ok) return h;
    }
    return groupSend(C, group.chat_id, 'copyMessage', {
      chat_id: group.chat_id, from_chat_id: user.id, message_id: m.message_id, message_thread_id: thread,
      reply_parameters: rt ? { message_id: rt.reply_msg, allow_sending_without_reply: true } : undefined,
    }, 'support', `${group.chat_id}:${user.id}:${m.message_id}`);
  };
  let r = await send(group.support_thread);
  if (!r.ok && /TOPIC_CLOSED/i.test(r.description || '')) {
    await tg(C, 'reopenForumTopic', { chat_id: group.chat_id, message_thread_id: group.support_thread });
    r = await send(group.support_thread);
  } else if (!r.ok && TOPIC_GONE.test(r.description || '')) { // ветку удалили руками — создаём заново
    await run(C, 'UPDATE groups SET support_thread = NULL WHERE chat_id = ?', group.chat_id);
    const { thread } = await makeWorkTopic(C, group.chat_id, 'support');
    if (thread) r = await send(thread);
  }
  return r.ok;
}

async function supportHead(C, user) {
  const s = await one(C, `SELECT SUM(status = 'done') AS done, MAX(CASE WHEN status IN ('new', 'taken') THEN id END) AS open
    FROM orders WHERE user_id = ?`, user.id);
  const nick = user.username ? `@${esc(user.username)}` : 'без ника';
  return [
    `🆘 <b>${esc(user.name || 'Без имени')}</b> · ${nick} · <a href="tg://user?id=${user.id}">ID ${user.id}</a>`,
    `Язык: ${esc(user.lang || '—')} · район: ${esc(user.district || '—')} · выданных броней: ${(s && s.done) || 0}`
      + `${s && s.open ? ` · бронь в работе: №${orderNo(s.open)}` : ''}`,
    '↩️ Ответить — свайп влево по его сообщению.',
  ].join('\n');
}

// Администратор пишет в ветку поддержки: ответ (свайпом) на сообщение покупателя уходит этому покупателю
async function supportFromGroup(C, m, group) {
  if ((m.text || m.caption || '').trimStart().startsWith('!')) return; // для своих
  const rt = m.reply_to_message;
  const row = rt && rt.message_id !== m.message_thread_id
    && await one(C, 'SELECT user_id, user_msg FROM support WHERE group_chat = ? AND group_msg = ?', m.chat.id, rt.message_id);
  if (!row) { // не ответ покупателю — подскажем, как ответить (не чаще раза в 10 минут)
    const key = `support_hint:${m.chat.id}`;
    if (C.now - (Number(await getMeta(C, key)) || 0) < 10 * 60e3) return;
    await setMeta(C, key, C.now);
    return reply(C, m, 'ℹ️ Покупателю это не ушло. Чтобы ответить, свайпните влево по его сообщению (или «Ответить») и напишите ответ. Переписка между своими — начинайте с «!».');
  }
  if (!(await isStaff(C, m.chat.id, m))) return reply(C, m, '⛔ Отвечать покупателям могут только администраторы этой группы.');
  const user = await getUser(C, row.user_id);
  if (!user) return;
  if (isBanned(user)) return reply(C, m, '⛔ Покупатель заблокирован — сообщение не отправлено.');
  const r = await tg(C, 'copyMessage', {
    chat_id: user.id, from_chat_id: m.chat.id, message_id: m.message_id, protect_content: true,
    reply_parameters: row.user_msg ? { message_id: row.user_msg, allow_sending_without_reply: true } : undefined,
  });
  if (!r.ok) {
    if (r.error_code === 403) {
      await run(C, 'UPDATE users SET blocked = 1 WHERE id = ?', user.id);
      return reply(C, m, '⚠️ Не доставлено: покупатель заблокировал бота или удалил чат.');
    }
    return reply(C, m, `⚠️ Не доставлено: ${esc(r.description || 'ошибка Telegram')}`);
  }
  await run(C, 'INSERT OR REPLACE INTO support (group_chat, group_msg, user_id, user_msg, at) VALUES (?, ?, ?, ?, ?)',
    m.chat.id, m.message_id, user.id, r.result.message_id, C.now);
  await track(C, user.id, r.result.message_id);
  await run(C, 'UPDATE users SET support_until = ?, last_activity = ? WHERE id = ?', C.now + SUPPORT_MIN * 60e3, C.now, user.id);
  await tg(C, 'setMessageReaction', { chat_id: m.chat.id, message_id: m.message_id, reaction: [{ type: 'emoji', emoji: '👌' }] }, 0);
}

// Кого-то не пустило — пишем в ветку поддержки (группа его района или первая), с кнопкой «✅ Пустить» для владельца
async function noteDenied(C, user, where) {
  if (!user || user.banned) return; // заблокировал менеджер — об этом не сообщаем
  const group = (user.district && await one(C, 'SELECT * FROM groups WHERE district = ? AND support_thread IS NOT NULL', user.district))
    || await anySupportGroup(C);
  if (!group) return;
  const claim = await run(C, 'UPDATE users SET denied_at = ? WHERE id = ? AND COALESCE(denied_at, 0) < ?', C.now, user.id, C.now - DENY_NOTE_D * 86400e3);
  if (!claim.meta || !claim.meta.changes) return; // уже сообщали на этой неделе
  await groupSend(C, group.chat_id, 'sendMessage', { chat_id: group.chat_id, message_thread_id: group.support_thread, parse_mode: 'HTML',
    text: deniedText(C, user, where), reply_markup: allowButtons(user.id, false) });
}

function deniedText(C, user, where, by) {
  const nick = user.username ? `@${esc(user.username)}` : 'без ника';
  const lang = String(user.lang || '').toLowerCase();
  const why = langBlocked(C, lang) ? `язык Telegram «${esc(lang)}» (магазин открыт для ${C.cfg.langs.join(', ')})`
    : 'заблокирован в таблице (лист «Подписчики»)';
  return [
    `🚫 <b>Не пустило${where ? ` ${where}` : ''}</b>`,
    `👤 ${esc(user.name || 'Без имени')} · ${nick} · <a href="tg://user?id=${user.id}">ID ${user.id}</a>`,
    `Причина: ${why}.`,
    '',
    user.allowed ? `✅ Пущен${by ? ` (${esc(by)})` : ''}: магазин и бот открыты для него с любым языком.`
      : `Свой человек? «✅ Пустить» — откроет ему магазин и бота с любым языком. Нажать может только владелец.${by ? `\n⛔ Доступ закрыт (${esc(by)}).` : ''}`,
  ].join('\n');
}

const allowButtons = (userId, allowed) => ({ inline_keyboard: [[allowed
  ? { text: '↩️ Закрыть доступ', callback_data: `a:${userId}:0` } : { text: '✅ Пустить', callback_data: `a:${userId}:1` }]] });

async function allowFromButton(C, q, userId, allow, answer) {
  if (!q.from || !C.cfg.owners.includes(q.from.id)) return answer('Пускать может только владелец');
  await run(C, 'UPDATE users SET allowed = ? WHERE id = ?', allow ? 1 : 0, userId);
  const user = await getUser(C, userId);
  if (!user) return answer('Человек не найден');
  await tg(C, 'editMessageText', { chat_id: q.message.chat.id, message_id: q.message.message_id, parse_mode: 'HTML',
    text: deniedText(C, user, null, staffName(q)), reply_markup: allowButtons(user.id, allow) });
  if (!allow) return answer('⛔ Доступ закрыт');
  const L = T[langOf(user.lang)];
  const r = user.banned ? { ok: false } : await tg(C, 'sendMessage', { chat_id: user.id, parse_mode: 'HTML', text: L.opened, reply_markup: helloButtons(C, L) });
  return answer(r.ok ? '✅ Пущен. Бот написал ему, что доступ открыт' : '✅ Пущен. Пусть откроет магазин заново');
}

// Меню команд бота (кнопка «/» в чате). Поменяли список — допишите версию: бот обновит меню сам, по расписанию.
const COMMANDS_V = 'v2-support';
const BUYER_COMMANDS = {
  ru: [['start', 'Магазин и чат с менеджером'], ['support', 'Служба поддержки']],
  uk: [['start', 'Магазин і чат з менеджером'], ['support', 'Служба підтримки']],
  en: [['start', 'Shop and chat with the manager'], ['support', 'Support']],
};
const STAFF_COMMANDS = [
  ['stats', 'Статистика вкусов'], ['clients', 'Список покупателей (файл)'], ['ban', 'Заблокировать покупателя (в его теме)'],
  ['unban', 'Разблокировать покупателя'], ['help', 'Как здесь работать'],
];
async function syncCommands(C) {
  if (await getMeta(C, 'commands') === COMMANDS_V) return;
  const list = (rows) => rows.map(([command, description]) => ({ command, description }));
  const res = [
    await tg(C, 'setMyCommands', { commands: list(BUYER_COMMANDS.ru), scope: { type: 'all_private_chats' } }),
    await tg(C, 'setMyCommands', { commands: list(BUYER_COMMANDS.uk), scope: { type: 'all_private_chats' }, language_code: 'uk' }),
    await tg(C, 'setMyCommands', { commands: list(BUYER_COMMANDS.en), scope: { type: 'all_private_chats' }, language_code: 'en' }),
    await tg(C, 'setMyCommands', { commands: list(STAFF_COMMANDS), scope: { type: 'all_chat_administrators' } }),
  ];
  if (res.every((r) => r.ok)) await setMeta(C, 'commands', COMMANDS_V);
}

// Сторож: если вебхук бота кто-то переключил на свой сервер — возвращаем и пишем владельцам
async function watchWebhook(C) {
  const want = await getMeta(C, 'webhook_url');
  if (!want) return;
  const r = await tg(C, 'getWebhookInfo');
  if (!r.ok || r.result.url === want) return;
  await setWebhook(C, want);
  const text = `⚠️ HORN HUB: бот был подключён к чужому адресу (${esc(r.result.url || 'пусто')}). Я вернул его обратно.\n\n`
    + 'Похоже, токен бота у посторонних — смените его: @BotFather → /mybots → бот → API Token → Revoke. '
    + 'Новый вставьте в Cloudflare (секрет BOT_TOKEN) и в свойства скрипта Google-таблицы (BOT_TOKEN), '
    + `затем откройте ${want.replace(/\/tg$/, '/setup')}`;
  for (const id of C.cfg.owners) await tg(C, 'sendMessage', { chat_id: id, text });
}

/* ── Первый запуск ─────────────────────────────────────────────────────── */
function setWebhook(C, url) {
  return webhookSecret(C).then((secret) => tg(C, 'setWebhook', {
    url, secret_token: secret, allowed_updates: ['message', 'callback_query', 'my_chat_member'], max_connections: 20,
  }));
}

async function setup(C, url) {
  const me = await tg(C, 'getMe');
  if (!me.ok) return `Токен не работает: ${me.description}. Проверьте BOT_TOKEN.`;
  memo.botUser = me.result;
  const r = await setWebhook(C, url);
  if (!r.ok) return `Не удалось подключить вебхук: ${r.description}`;
  await setMeta(C, 'webhook_url', url);
  await setMeta(C, 'commands', '');
  await syncCommands(C);
  const groups = await all(C, 'SELECT district FROM groups');
  const bound = groups.map((g) => g.district);
  const left = C.cfg.districts.filter((d) => !bound.includes(d));
  // представляемся таблице: её сторож запомнит этот сервер и не будет считать его чужим
  let sheet = '';
  if (C.env.SHEET_HOOK) {
    const out = await sheetPost(C, '', '').catch(() => ({}));
    sheet = out.access === 'ok' ? 'Google-таблица знает этот сервер — сторож не поднимет ложную тревогу.'
      : '⚠️ Google-таблица не ответила как надо: обновите в ней скрипт bot/hornhub-bot.gs (новая версия развертывания) и откройте эту страницу ещё раз.';
  }
  return [
    `✅ Бот @${me.result.username} подключён к этому серверу.`,
    sheet,
    bound.length ? `Подключены группы районов: ${bound.join(', ')}.` : 'Группы районов ещё не подключены.',
    left.length ? `Осталось подключить: ${left.join(', ')} — в группе района отправьте /bind ${left[0]}` : '',
  ].filter(Boolean).join('\n');
}

/* ── Google-таблица: список подписчиков и блокировки ───────────────────── */
// Подписываем запрос токеном бота — таблица проверяет подпись тем же токеном.
// Пустой userJson — сервер только сообщает таблице свой адрес (при установке).
async function sheetPost(C, userJson, lastMessage) {
  const ts = String(Math.floor(C.now / 1000));
  const body = { type: 'botUser', user: userJson, lastMessage, ts, webhook: await getMeta(C, 'webhook_url') || '' };
  body.sig = hex(await hmac(C.env.BOT_TOKEN, `${ts}\n${userJson}\n${lastMessage}\n${body.webhook}`));
  const res = await fetch(C.env.SHEET_HOOK, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body), redirect: 'follow' });
  return res.json().catch(() => ({}));
}

// Не чаще раза в минуту на человека. Ответ «blocked» — человек заблокирован в таблице.
function syncSheet(C, from, lastMessage, user) {
  const hook = C.env.SHEET_HOOK;
  if (!hook || (user && C.now - (user.sheet_at || 0) < 60e3)) return;
  const job = (async () => {
    await run(C, 'UPDATE users SET sheet_at = ? WHERE id = ?', C.now, from.id);
    const out = await sheetPost(C, JSON.stringify({
      id: from.id, username: from.username || '', first_name: from.first_name || '', last_name: from.last_name || '',
      language_code: from.language_code || '',
    }), lastMessage || '');
    if (out.access === 'blocked' || out.access === 'ok') {
      await run(C, 'UPDATE users SET sheet_banned = ? WHERE id = ?', out.access === 'blocked' ? 1 : 0, from.id);
    }
  })().catch((e) => console.log('таблица', String(e)));
  if (C.ctx && C.ctx.waitUntil) C.ctx.waitUntil(job);
}
