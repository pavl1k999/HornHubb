/**
 * HORN HUB — подписчики бота, рассылка, удаление спама и сторож бота.
 *
 * Ставится в Google-таблицу: Расширения → Apps Script → вставить этот файл целиком.
 * Пошаговая инструкция — в README репозитория, раздел «Защита бота».
 *
 * Токен бота НЕ пишите в код: Настройки проекта (шестерёнка) → Свойства скрипта →
 * добавить свойство BOT_TOKEN со значением нового токена из @BotFather.
 */

const SHEET_SUBS = 'Подписчики';
const SUBS_HEADER = ['chat_id', 'username', 'Имя', 'Язык', 'Первый вход', 'Последний вход', 'Статус', 'Последнее сообщение'];
// Впишите в колонку «Статус» — магазин для этого человека закроется, рассылки ему не уходят.
// Снять блокировку — написать «активен».
const BAN_STATUS = 'заблокирован';
// Языки приложения Telegram, для которых магазин открыт (как ALLOWED_LANGS в js/app.js).
// Остальным рассылки не уходят. Пустой список [] — всем.
const ALLOWED_LANGS = ['uk', 'ru', 'en'];
// Адрес магазина. Кнопка в рассылке открывает его внутри Telegram (в браузере магазин не откроется — так задумано).
const SHOP_URL = 'https://pavl1k999.github.io/HornHubb/';
// Готовое сообщение «магазин открыт» — каждому на языке его Telegram (украинский, английский, остальным — русский)
const SHOP_OPEN_MSG = {
  ru: { text: '✅ Технические работы окончились — магазин снова открыт!\n\n' +
      'Что нового:\n' +
      '• Заказ теперь уходит сразу: нажмите «Отправить заказ» — его получит менеджер вашего района. Копировать и пересылать ничего не нужно.\n' +
      '• Подтверждение придёт сюда, в чат с ботом. Здесь же менеджер напишет вам и уточнит, во сколько вы заберёте заказ.\n' +
      '• Оплата — только наличными.\n' +
      '• Новый район — Ursus.\n\n' +
      '🛍 Магазин — кнопка ниже (открывается только в Telegram).\n' +
      '💬 Вопрос менеджеру — просто напишите сюда.', button: '🛍 Открыть магазин' },
  uk: { text: '✅ Технічні роботи закінчилися — магазин знову відкритий!\n\n' +
      'Що нового:\n' +
      '• Замовлення тепер надсилається одразу: натисніть «Надіслати замовлення» — його отримає менеджер вашого району. Нічого копіювати й пересилати не потрібно.\n' +
      '• Підтвердження прийде сюди, в чат із ботом. Тут же менеджер напише вам і уточнить, о котрій ви заберете замовлення.\n' +
      '• Оплата — лише готівкою.\n' +
      '• Новий район — Ursus.\n\n' +
      '🛍 Магазин — кнопка нижче (відкривається тільки в Telegram).\n' +
      '💬 Питання менеджеру — просто напишіть сюди.', button: '🛍 Відкрити магазин' },
  en: { text: '✅ Maintenance is over — the shop is open again!\n\n' +
      'What’s new:\n' +
      '• Orders now go straight through: tap “Send order” and the manager of your district gets it. No need to copy or forward anything.\n' +
      '• The confirmation will arrive here, in the chat with the bot. The manager will write to you here to agree on when you pick up the order.\n' +
      '• Cash only.\n' +
      '• New district — Ursus.\n\n' +
      '🛍 The shop — button below (opens only in Telegram).\n' +
      '💬 Question for the manager — just write here.', button: '🛍 Open the shop' },
};
// Сервер бота поддержки (bot-server). Если сервер сам представился таблице (свойство скрипта botServer), берётся оттуда.
const BOT_SERVER = 'https://hornhub-bot.hornhub.workers.dev';
const TIME_BUDGET_MS = 5 * 60 * 1000; // Apps Script даёт 6 минут на запуск — останавливаемся заранее
const DELETE_DEPTH = 100;             // сколько последних сообщений в каждом чате пытаться удалить

/* ── Меню в таблице ─────────────────────────────────────── */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('HORN HUB')
    .addItem('🧹 Удалить спам у всех (последние 48 часов)', 'cleanupSpam')
    .addItem('📣 Разослать сообщение всем', 'broadcast')
    .addItem('✅ Сообщить всем: магазин открыт', 'announceShopOpen')
    .addItem('👥 Передать подписчиков боту', 'sendSubsToBot')
    .addSeparator()
    .addItem('🛡 Включить сторожа бота (раз в час)', 'installGuard')
    .addItem('ℹ️ Проверить бота', 'checkBot')
    .addToUi();
}

/* ── Telegram ───────────────────────────────────────────── */
function token_() {
  const t = PropertiesService.getScriptProperties().getProperty('BOT_TOKEN');
  if (!t) throw new Error('Не задан BOT_TOKEN: Настройки проекта → Свойства скрипта → BOT_TOKEN');
  return t.trim();
}

function tg_(method, payload) {
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token_() + '/' + method, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload || {}),
    muteHttpExceptions: true,
  });
  let data;
  try { data = JSON.parse(res.getContentText()); } catch (e) { data = { ok: false, description: res.getContentText() }; }
  // лимит Telegram на частоту — ждём, сколько он просит, и повторяем
  if (!data.ok && data.parameters && data.parameters.retry_after) {
    Utilities.sleep((data.parameters.retry_after + 1) * 1000);
    return tg_(method, payload);
  }
  return data;
}

/* ── Магазин присылает сюда покупателя, который открыл магазин ──
   В ответ магазин узнаёт, не заблокирован ли покупатель: {"access": "ok" | "blocked"}.
   Сервер бота поддержки (bot-server) присылает сюда тех, кто написал боту (type: "botUser"). */
function doPost(e) {
  let access = 'unknown';
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.type === 'botUser') {
      access = saveBotUser_(body);
    } else {
      const user = verifyInitData_(body.initData || '', token_());
      if (user && user.id) access = saveSubscriber_(user) ? 'blocked' : 'ok';
    }
  } catch (err) {
    console.warn('doPost: ' + err);
  }
  return ContentService.createTextOutput(JSON.stringify({ access: access }))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('HORN HUB: подписчики собираются');
}

// Проверка подписи Telegram: в список попадают только настоящие покупатели из Telegram
function verifyInitData_(initData, botToken) {
  if (!initData || !botToken) return null;
  const params = {};
  initData.split('&').forEach(function (pair) {
    const i = pair.indexOf('=');
    if (i < 0) return;
    params[decodeURIComponent(pair.slice(0, i))] = decodeURIComponent(pair.slice(i + 1).replace(/\+/g, ' '));
  });
  const hash = params.hash;
  if (!hash) return null;
  delete params.hash;
  const check = Object.keys(params).sort().map(function (k) { return k + '=' + params[k]; }).join('\n');
  const secret = Utilities.computeHmacSha256Signature(botToken, 'WebAppData');
  const sign = Utilities.computeHmacSha256Signature(Utilities.newBlob(check).getBytes(), secret);
  const hex = sign.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  if (hex !== hash) return null;
  try { return JSON.parse(params.user || 'null'); } catch (e) { return null; }
}

// Сервер бота подписывает данные тем же токеном бота — чужой запрос не пройдёт
function hmacHex_(message, key) {
  const sign = Utilities.computeHmacSha256Signature(Utilities.newBlob(message).getBytes(), Utilities.newBlob(key).getBytes());
  return sign.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function saveBotUser_(body) {
  const token = token_();
  const ts = Number(body.ts);
  if (!ts || Math.abs(Date.now() / 1000 - ts) > 300) return 'unknown'; // старый или поддельный запрос
  const user = String(body.user || ''), last = String(body.lastMessage || ''), hook = String(body.webhook || '');
  if (hmacHex_(ts + '\n' + user + '\n' + last + '\n' + hook, token) !== String(body.sig || '')) return 'unknown';
  // адрес сервера бота запоминаем один раз — сторож не будет считать его чужим.
  // Сменили адрес сервера — удалите свойство скрипта botServer, оно запишется заново.
  const props = PropertiesService.getScriptProperties();
  if (/^https?:\/\//.test(hook) && !props.getProperty('botServer')) props.setProperty('botServer', hook);
  if (!user) return 'ok'; // сервер только представился (при установке)
  const u = JSON.parse(user);
  if (!u || !/^\d+$/.test(String(u.id))) return 'unknown';
  const time = Utilities.formatDate(new Date(ts * 1000), Session.getScriptTimeZone(), 'dd.MM HH:mm');
  return saveSubscriber_(u, last ? time + ' — ' + last.slice(0, 300) : '') ? 'blocked' : 'ok';
}

/* ── Лист «Подписчики» ──────────────────────────────────── */
function subsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_SUBS);
  if (!sh) {
    sh = ss.insertSheet(SHEET_SUBS);
    sh.getRange(1, 1, 1, SUBS_HEADER.length).setValues([SUBS_HEADER]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange('A:A').setNumberFormat('@');
  }
  // новая колонка в уже созданном листе
  if (sh.getRange(1, SUBS_HEADER.length).getValue() === '') {
    sh.getRange(1, 1, 1, SUBS_HEADER.length).setValues([SUBS_HEADER]).setFontWeight('bold');
  }
  return sh;
}

function isBanned_(status) {
  return String(status || '').trim().toLowerCase() === BAN_STATUS;
}

function langBlocked_(lang) {
  lang = String(lang || '').toLowerCase();
  if (!lang || !ALLOWED_LANGS.length) return false; // язык неизвестен — не закрываем
  return !ALLOWED_LANGS.some(function (l) { return lang === l || lang.indexOf(l + '-') === 0; });
}

// Текст из Telegram кладём в таблицу как текст: «=…» не должно стать формулой
function plain_(s) {
  s = String(s || '');
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

// Что человек написал боту — для колонки «Последнее сообщение»
function messageText_(m) {
  const kinds = ['photo', 'video', 'sticker', 'voice', 'video_note', 'document', 'audio', 'animation', 'contact', 'location'];
  const kind = kinds.filter(function (k) { return m[k]; })[0];
  const text = m.text || m.caption || '[' + (kind || 'сообщение') + ']';
  const time = Utilities.formatDate(new Date(m.date * 1000), Session.getScriptTimeZone(), 'dd.MM HH:mm');
  return time + ' — ' + text.slice(0, 300);
}

// Записывает или обновляет человека в списке. Возвращает true, если он заблокирован в таблице.
function saveSubscriber_(u, lastMessage) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sh = subsSheet_();
    const now = new Date();
    const username = u.username ? '@' + u.username : '';
    const name = plain_([u.first_name, u.last_name].filter(function (x) { return x; }).join(' '));
    const found = sh.getRange('A:A').createTextFinder(String(u.id)).matchEntireCell(true).findNext();
    if (found) {
      const row = found.getRow();
      const status = sh.getRange(row, 7).getValue();
      const banned = isBanned_(status);
      sh.getRange(row, 2, 1, 3).setValues([[username, name, u.language_code || '']]);
      sh.getRange(row, 6, 1, 2).setValues([[now, banned ? status : 'активен']]); // блокировку не снимаем
      if (lastMessage) sh.getRange(row, 8).setValue(plain_(lastMessage));
      return banned;
    }
    sh.appendRow([String(u.id), username, name, u.language_code || '', now, now, 'активен', plain_(lastMessage)]);
    return false;
  } finally {
    lock.releaseLock();
  }
}

function subscribers_() {
  const sh = subsSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 7).getValues()
    .map(function (r, i) { return { row: i + 2, id: String(r[0]).trim(), lang: String(r[3]), status: String(r[6]) }; })
    .filter(function (s) { return /^\d+$/.test(s.id) && s.status !== 'заблокировал бота'; });
}

// Кому идёт задача: рассылки — без заблокированных и без закрытых языков, удаление спама — всем
function audience_(type) {
  const all = subscribers_();
  if (String(type).indexOf('broadcast') !== 0) return all;
  return all.filter(function (s) { return !isBanned_(s.status) && !langBlocked_(s.lang); });
}

function markStatus_(row, description) {
  const cell = subsSheet_().getRange(row, 7);
  if (isBanned_(cell.getValue())) return; // блокировку, которую поставили вручную, не трогаем
  const d = String(description || '').toLowerCase();
  const status = /blocked|deactivated|chat not found|user not found/.test(d) ? 'заблокировал бота' : 'ошибка: ' + description;
  cell.setValue(plain_(status));
}

/* ── Удаление спама в одном чате ────────────────────────────
   Узнаём номер последнего сообщения в чате (отправляем своё),
   затем удаляем сообщения до него. Telegram даёт удалить только
   сообщения не старше 48 часов — более старые просто пропускаются. */
function cleanChat_(chatId, notice) {
  const sent = tg_('sendMessage', { chat_id: chatId, text: notice || '🧹', disable_notification: true });
  if (!sent.ok) return sent;
  const top = sent.result.message_id;
  const ids = [];
  for (let m = Math.max(1, top - DELETE_DEPTH); m < top; m++) ids.push(m);
  if (!notice) ids.push(top); // без предупреждения удаляем и служебное сообщение
  const res = tg_('deleteMessages', { chat_id: chatId, message_ids: ids });
  if (!res.ok) {
    // запасной путь: по одному, самые свежие
    ids.slice(-30).forEach(function (m) { tg_('deleteMessage', { chat_id: chatId, message_id: m }); });
  }
  return { ok: true };
}

/* ── Длинные задачи по всем подписчикам (с продолжением) ──── */
function runForAll_(job, perChat) {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const subs = audience_(job.type);
  if (!subs.length) { ui.alert('В списке пока нет подписчиков.'); return; }

  const saved = JSON.parse(props.getProperty('job') || 'null');
  let start = 0;
  if (saved && saved.type === job.type && saved.index < subs.length) {
    const again = ui.alert('Продолжить с места остановки (' + saved.index + ' из ' + subs.length + ')?', ui.ButtonSet.YES_NO);
    if (again === ui.Button.YES) { start = saved.index; job = saved; }
  }

  const began = Date.now();
  let done = 0, failed = 0;
  for (let i = start; i < subs.length; i++) {
    if (Date.now() - began > TIME_BUDGET_MS) {
      job.index = i;
      props.setProperty('job', JSON.stringify(job));
      ui.alert('Обработано ' + i + ' из ' + subs.length + '. Время одного запуска закончилось — ' +
        'запустите этот же пункт меню ещё раз, он продолжит с места остановки.');
      return;
    }
    const r = perChat(subs[i], job);
    if (r && r.ok === false) { failed++; markStatus_(subs[i].row, r.description); } else done++;
    Utilities.sleep(40);
  }
  props.deleteProperty('job');
  ui.alert('Готово: ' + done + ' чатов' + (failed ? ', не получилось: ' + failed + ' (см. колонку «Статус»)' : '') + '.');
}

/* ── 🧹 Удалить спам у всех ─────────────────────────────── */
function cleanupSpam() {
  const ui = SpreadsheetApp.getUi();
  const ok = ui.alert('Удалить спам у всех подписчиков?',
    'В каждом чате бота будут удалены сообщения за последние 48 часов (так позволяет Telegram).\n\n' +
    'ВАЖНО: сначала смените токен в @BotFather и вставьте новый в BOT_TOKEN — иначе мошенник продолжит рассылку.',
    ui.ButtonSet.OK_CANCEL);
  if (ok !== ui.Button.OK) return;
  const p = ui.prompt('Сообщение, которое останется в чате после очистки',
    'Например: «Внимание! Недавно от имени нашего бота приходила реклама — это были мошенники, мы её удалили.»\n' +
    'Оставьте пустым, если ничего писать не нужно.', ui.ButtonSet.OK_CANCEL);
  if (p.getSelectedButton() !== ui.Button.OK) return;
  runForAll_({ type: 'cleanup', notice: p.getResponseText().trim() }, function (s, job) {
    return cleanChat_(s.id, job.notice);
  });
}

/* ── 📣 Разослать сообщение всем ────────────────────────── */
function broadcast() {
  const ui = SpreadsheetApp.getUi();
  const p = ui.prompt('Текст рассылки', 'Сообщение получат подписчики из листа «Подписчики», ' +
    'кроме заблокированных и тех, у кого Telegram не на украинском, русском или английском.', ui.ButtonSet.OK_CANCEL);
  if (p.getSelectedButton() !== ui.Button.OK) return;
  const text = p.getResponseText().trim();
  if (!text) return;
  const n = audience_('broadcast').length;
  if (ui.alert('Отправить сообщение ' + n + ' подписчикам?', text, ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  runForAll_({ type: 'broadcast', text: text }, function (s, job) {
    return tg_('sendMessage', { chat_id: s.id, text: job.text });
  });
}

/* ── ✅ Сообщить всем: магазин открыт ─────────────────────── */
function msgLang_(lang) {
  lang = String(lang || '').toLowerCase();
  if (lang.indexOf('uk') === 0) return 'uk';
  if (lang.indexOf('en') === 0) return 'en';
  return 'ru';
}

function announceShopOpen() {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const subs = audience_('broadcast-open');
  const count = { ru: 0, uk: 0, en: 0 };
  subs.forEach(function (s) { count[msgLang_(s.lang)]++; });
  const preview = ['ru', 'uk', 'en'].map(function (l) {
    return l.toUpperCase() + ' — ' + count[l] + ' чел.:\n' + SHOP_OPEN_MSG[l].text + '\n[ ' + SHOP_OPEN_MSG[l].button + ' ]';
  }).join('\n\n');
  if (ui.alert('Сообщить ' + subs.length + ' подписчикам, что магазин открыт?', preview, ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;

  // защита от повторного нажатия: то же сообщение второй раз за сутки — только после подтверждения
  const saved = JSON.parse(props.getProperty('job') || 'null');
  const resuming = saved && saved.type === 'broadcast-open';
  const last = Number(props.getProperty('shopOpenSentAt')) || 0;
  if (!resuming && Date.now() - last < 24 * 3600 * 1000) {
    const when = Utilities.formatDate(new Date(last), Session.getScriptTimeZone(), 'dd.MM HH:mm');
    if (ui.alert('Это сообщение уже отправляли ' + when + '. Отправить ещё раз всем?', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  }
  if (!resuming) props.setProperty('shopOpenSentAt', String(Date.now()));

  runForAll_({ type: 'broadcast-open' }, function (s) {
    const m = SHOP_OPEN_MSG[msgLang_(s.lang)];
    const r = tg_('sendMessage', { chat_id: s.id, text: m.text,
      reply_markup: { inline_keyboard: [[{ text: m.button, web_app: { url: SHOP_URL } }]] } });
    // если Telegram не принял кнопку — отправляем без неё (ссылку на сайт не даём: он открывается только в Telegram)
    if (!r.ok && /button|web_app/i.test(String(r.description))) return tg_('sendMessage', { chat_id: s.id, text: m.text });
    return r;
  });
}

/* ── 👥 Передать подписчиков боту ─────────────────────────
   Ветка «📢 СООБЩЕНИЕ ВСЕМ УЧАСТНИКАМ!» в группах рассылает через сервер бота — всем, кого он знает.
   Передаём ему весь лист «Подписчики», чтобы сообщение из ветки дошло до всех. Дальше раз в час это делает сторож.
   Запрос подписан токеном бота — сервер проверяет подпись тем же токеном. */
function botServer_() {
  const saved = PropertiesService.getScriptProperties().getProperty('botServer') || '';
  return (/^https?:\/\//.test(saved) ? saved : BOT_SERVER).replace(/\/tg\/?$/, '').replace(/\/+$/, '');
}

function pushSubsToBot_() {
  const sh = subsSheet_();
  const last = sh.getLastRow();
  const rows = last < 2 ? [] : sh.getRange(2, 1, last - 1, 7).getValues();
  const time = function (v) { return v instanceof Date ? v.getTime() : 0; };
  const list = rows
    .filter(function (r) { return /^\d+$/.test(String(r[0]).trim()) && String(r[6]) !== 'заблокировал бота'; })
    .map(function (r) {
      return { id: String(r[0]).trim(), username: String(r[1]), name: String(r[2]), lang: String(r[3]),
        first: time(r[4]), seen: time(r[5]), banned: isBanned_(r[6]) };
    });
  const token = token_();
  let out = { ok: true, got: 0, added: 0, total: 0, reach: 0 }, added = 0, got = 0;
  for (let i = 0; i === 0 || i < list.length; i += 500) {
    const subs = JSON.stringify(list.slice(i, i + 500));
    const ts = String(Math.floor(Date.now() / 1000));
    const res = UrlFetchApp.fetch(botServer_() + '/subs', {
      method: 'post', contentType: 'text/plain', muteHttpExceptions: true,
      payload: JSON.stringify({ ts: ts, subs: subs, sig: hmacHex_('subs\n' + ts + '\n' + subs, token) }),
    });
    try { out = JSON.parse(res.getContentText()); } catch (e) { out = { ok: false, error: 'HTTP ' + res.getResponseCode() }; }
    if (!out.ok) return out;
    added += out.added; got += out.got;
  }
  out.added = added; out.got = got;
  return out;
}

function sendSubsToBot() {
  const ui = SpreadsheetApp.getUi();
  let r;
  try { r = pushSubsToBot_(); } catch (e) { r = { ok: false, error: String(e) }; }
  if (!r.ok) {
    ui.alert('Не получилось передать подписчиков боту',
      r.error === 'sig' ? 'Сервер бота не принял подпись: BOT_TOKEN в свойствах скрипта не такой, как у сервера бота в Cloudflare. ' +
        'Вставьте в обоих местах один и тот же (новый) токен.' : 'Ответ сервера: ' + r.error + '. Попробуйте ещё раз через минуту.',
      ui.ButtonSet.OK);
    return;
  }
  // раз в час новых подписчиков передаёт сторож — включаем его, если он ещё не включён
  const guard = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'guardBot'; });
  if (!guard) ScriptApp.newTrigger('guardBot').timeBased().everyHours(1).create();
  ui.alert('Готово',
    'Передано из таблицы: ' + r.got + ' (новых для бота: ' + r.added + ').\n' +
    'Сообщение из ветки «📢 СООБЩЕНИЕ ВСЕМ УЧАСТНИКАМ!» теперь получат: ' + r.reach + ' чел. ' +
    '(кроме заблокированных и тех, у кого Telegram не на украинском, русском или английском).\n\n' +
    'Новых подписчиков бот будет получать сам раз в час.', ui.ButtonSet.OK);
}

/* ── ℹ️ Проверить бота ───────────────────────────────────── */
function checkBot() {
  const ui = SpreadsheetApp.getUi();
  const me = tg_('getMe');
  if (!me.ok) { ui.alert('Токен не работает: ' + me.description + '\nПроверьте BOT_TOKEN в свойствах скрипта.'); return; }
  collectFromUpdates_();
  const report = guardReport_();
  ui.alert('Бот @' + me.result.username + ' подключён.\nПодписчиков в списке: ' + subscribers_().length +
    ', получают рассылку: ' + audience_('broadcast').length + '\n\n' +
    (report.length ? '⚠️ ТРЕВОГА:\n' + report.join('\n') : '🛡 Признаков чужого доступа к боту не найдено.'));
}

/* ── 🛡 Сторож бота ─────────────────────────────────────────
   Раз в час проверяет признаки того, что токеном пользуется кто-то ещё,
   и пишет вам на почту. Сам токен поменять может только владелец в @BotFather. */
function installGuard() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'guardBot') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('guardBot').timeBased().everyHours(1).create();
  const me = tg_('getMe');
  if (me.ok) PropertiesService.getScriptProperties().setProperty('botProfile', profile_());
  SpreadsheetApp.getUi().alert('Сторож включён: раз в час проверяет бота и при подозрении пишет на ' +
    Session.getEffectiveUser().getEmail() + '.');
}

function profile_() {
  const name = tg_('getMyName');
  const descr = tg_('getMyDescription');
  const short = tg_('getMyShortDescription');
  return JSON.stringify([
    name.ok ? name.result.name : '',
    descr.ok ? descr.result.description : '',
    short.ok ? short.result.short_description : '',
  ]);
}

function guardReport_() {
  const alerts = [];
  const me = tg_('getMe');
  if (!me.ok) return ['Токен в BOT_TOKEN не работает (' + me.description + '). Если вы его не меняли — проверьте @BotFather.'];

  // 1) кто-то подключил бота к своему серверу. Свой сервер бота поддержки (bot-server)
  //    запоминается сам при первом обращении (свойство botServer) — его не трогаем.
  const hook = tg_('getWebhookInfo');
  const own = PropertiesService.getScriptProperties().getProperty('botServer');
  if (hook.ok && hook.result.url && hook.result.url !== own) {
    alerts.push('Бот подключён к чужому серверу: ' + hook.result.url + '. Так перехватывают сообщения и список подписчиков.' +
      (own ? ' Ваш сервер бота: ' + own + ' — он сам вернёт бота себе в течение минуты, но токен всё равно смените.' : ''));
  }
  // 2) изменились имя или описание бота
  const saved = PropertiesService.getScriptProperties().getProperty('botProfile');
  if (saved && saved !== profile_()) alerts.push('Изменились имя или описание бота — если это не вы, токен у посторонних.');
  return alerts;
}

// Забираем новые сообщения боту и дописываем в список всех, кто нажал /start
// (даже если они ещё не открывали магазин). Telegram хранит такие сообщения 24 часа.
function collectFromUpdates_() {
  const props = PropertiesService.getScriptProperties();
  let offset = Number(props.getProperty('updOffset')) || 0;
  let added = 0;
  for (let k = 0; k < 10; k++) {
    const r = tg_('getUpdates', { offset: offset || undefined, limit: 100, timeout: 0, allowed_updates: ['message', 'my_chat_member'] });
    if (!r.ok || !r.result.length) break;
    r.result.forEach(function (u) {
      offset = u.update_id + 1;
      const m = u.message || u.my_chat_member;
      if (!m || !m.chat || m.chat.type !== 'private') return;
      if (u.my_chat_member && u.my_chat_member.new_chat_member.status === 'kicked') {
        const found = subsSheet_().getRange('A:A').createTextFinder(String(m.chat.id)).matchEntireCell(true).findNext();
        if (found) markStatus_(found.getRow(), 'blocked');
        return;
      }
      saveSubscriber_(m.from || m.chat, u.message ? messageText_(u.message) : '');
      added++;
    });
  }
  props.setProperty('updOffset', String(offset));
  return added;
}

function guardBot() {
  collectFromUpdates_();
  try { pushSubsToBot_(); } catch (e) { console.warn('подписчики → бот: ' + e); }
  const alerts = guardReport_();
  if (!alerts.length) return;
  const props = PropertiesService.getScriptProperties();
  const key = alerts.join('|');
  if (props.getProperty('lastAlert') === key) return; // не спамим одинаковыми письмами
  props.setProperty('lastAlert', key);
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(),
    '⚠️ HORN HUB: похоже, токен бота у посторонних',
    alerts.join('\n\n') + '\n\nЧто сделать:\n' +
    '1. @BotFather → /mybots → бот → API Token → Revoke current token.\n' +
    '2. Новый токен вставить в таблице: Расширения → Apps Script → Настройки проекта → Свойства скрипта → BOT_TOKEN.\n' +
    '3. Если была рассылка — в таблице меню HORN HUB → «Удалить спам у всех».');
}
