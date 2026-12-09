// Онлайн-економіка «Автономер UA» для Cloudflare Worker + D1.
// Підключення: у fetch існуючого Worker першим рядком:
//   const r = await handleOx(request, env); if (r) return r;
// Привязка бази очікується як env.DB, секрет Telegram-бота як env.BOT_TOKEN.
//
// Принципи безпеки:
//  * особа визначається тільки з перевіреного Telegram initData (HMAC), клієнтські баланси не приймаються;
//  * номери створює сервер (mint), клієнт не передає редкість, теги чи ціну;
//  * кожна операція з грошима — один db.batch() (атомарно, з відкатом при помилці);
//  * захист від повторів: умови status='open' + одноразовий серверний token запиту + UNIQUE у журналі;
//  * баланс не може піти в мінус завдяки CHECK(balance >= 0) у таблиці.

import { makeOnlinePlate, appraise, REGIONS, rollCode } from './gen.js';
import { ONLINE_PRICES, priceOf, regionOfCode } from './prices.js';

export const CFG = {
  START_BALANCE: 5000,
  MINT_COST: 100,
  MAX_PLATES: 100,
  MAX_OPEN_LISTINGS: 10,
  FEE_PCT: 5,
  AUTH_MAX_AGE_S: 86400,
  MAX_PRICE: 1_000_000_000,
  AUTH_FUTURE_SKEW_S: 60,
  QUOTE_TTL_MS: 300000,      // скільки діє показана ціна випадкового регіону
  IMPORT_MAX_TIER: 2,        // переносити можна лише номери до «Рідкісний» включно
  IMPORT_PER_DAY: 3,         // не більше стількох переносів за 24 години
  LOCAL_SNAPSHOT_MIN_MS: 10000,  // знімок локальної гри не частіше ніж раз на 10 с
  IMPORT_FEE_PCT: 40,        // плата за реєстрацію: % від серверної оцінки (спалюється)
  // Дозволені origin для CORS. Можна перевизначити секретом/змінною env.ALLOWED_ORIGINS (через кому).
  ORIGINS: ['https://h84799110-stack.github.io'],
};
const HOURS = [1, 6, 24];

/* ---------- утиліти ---------- */
const enc = new TextEncoder();
const rid = () => {
  const b = new Uint8Array(12); crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 16);
};
const isId = (s) => typeof s === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(s);
const isInt = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;
const db = (env) => env.DB;

function corsHeaders(env, req) {
  const origin = req.headers.get('Origin') || '';
  const allow = (env.ALLOWED_ORIGINS ? String(env.ALLOWED_ORIGINS).split(',') : CFG.ORIGINS).map((s) => s.trim()).filter(Boolean);
  const h = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  // Жодного "*": заголовок дозволу додається лише для origin зі списку.
  if (origin && allow.includes(origin)) h['Access-Control-Allow-Origin'] = origin;
  return h;
}
const send = (data, status, cors) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
});
class HttpErr extends Error { constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra || {}; } }
const fail = (status, code, extra) => { throw new HttpErr(status, code, extra); };

/* ---------- перевірка Telegram initData ---------- */
async function hmac(keyBytes, msgBytes) {
  const k = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, msgBytes));
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export async function verifyInitData(initData, botToken, nowMs = Date.now()) {
  if (!initData || initData.length > 4096 || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const entries = [...params.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const dcs = entries.map(([k, v]) => k + '=' + v).join('\n');
  const secret = await hmac(enc.encode('WebAppData'), enc.encode(botToken));
  const sig = await hmac(secret, enc.encode(dcs));
  const hex = Array.from(sig, (b) => b.toString(16).padStart(2, '0')).join('');
  if (!safeEq(hex, hash)) return null;
  const ad = Number(params.get('auth_date'));
  if (!Number.isFinite(ad) || ad <= 0) return null;
  if (ad > nowMs / 1000 + CFG.AUTH_FUTURE_SKEW_S) return null;   // auth_date з майбутнього
  if (nowMs / 1000 - ad > CFG.AUTH_MAX_AGE_S) return null;
  let user; try { user = JSON.parse(params.get('user') || ''); } catch { return null; }
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0) return null;
  const name = ([user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || 'Гравець').slice(0, 40);
  const username = typeof user.username === 'string' ? user.username.slice(0, 40) : null;
  const lang = typeof user.language_code === 'string' ? user.language_code.slice(0, 8) : null;
  return { id: user.id, name, username, lang };
}

async function authenticate(request, env, now) {
  const h = request.headers.get('Authorization') || '';
  if (!h.startsWith('tma ')) fail(401, 'unauthorized');
  const u = await verifyInitData(h.slice(4), env.BOT_TOKEN, now);
  if (!u) fail(401, 'unauthorized');
  return u;
}

async function ensurePlayer(d, u, now) {
  const row = await d.prepare('SELECT tg_id,name,last_seen,pub FROM ox_players WHERE tg_id=?').bind(u.id).first();
  if (!row) {
    await d.batch([
      d.prepare('INSERT OR IGNORE INTO ox_players(tg_id,pub,name,balance,created_at,last_seen) VALUES(?,?,?,?,?,?)')
        .bind(u.id, 'u_' + rid(), u.name, CFG.START_BALANCE, now, now),
      d.prepare("INSERT OR IGNORE INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT ?,?, 'grant','start',? WHERE NOT EXISTS(SELECT 1 FROM ox_ledger WHERE tg_id=? AND kind='grant')")
        .bind(u.id, CFG.START_BALANCE, now, u.id),
    ]);
  } else {
    if (!row.pub) await d.prepare('UPDATE ox_players SET pub=? WHERE tg_id=? AND pub IS NULL').bind('u_' + rid(), u.id).run();   // старі рядки без публічного id
    if (row.name !== u.name || now - row.last_seen > 60000) await d.prepare('UPDATE ox_players SET name=?,last_seen=? WHERE tg_id=?').bind(u.name, now, u.id).run();
  }
}

/* ---------- вибірки ---------- */
const STATS_SQL = `SELECT p.pub AS id, p.name, p.balance, p.created_at, p.buys, p.sells, p.vol_bought, p.vol_sold, p.auctions_won AS wins, p.mints,
  COALESCE((SELECT SUM(amount) FROM ox_inbox WHERE tg_id=p.tg_id AND claimable=1 AND claimed=0),0) AS inbox,
  COALESCE((SELECT SUM(bid) FROM ox_listings WHERE bidder=p.tg_id AND status='open' AND kind='auction'),0) AS reserved,
  COALESCE((SELECT SUM(value) FROM ox_plates WHERE owner=p.tg_id),0) AS plates_value,
  (SELECT COUNT(*) FROM ox_plates WHERE owner=p.tg_id) AS plates,
  COALESCE((SELECT MAX(value) FROM ox_plates WHERE owner=p.tg_id),0) AS best,
  p.balance + COALESCE((SELECT SUM(amount) FROM ox_inbox WHERE tg_id=p.tg_id AND claimable=1 AND claimed=0),0)
    + COALESCE((SELECT SUM(bid) FROM ox_listings WHERE bidder=p.tg_id AND status='open' AND kind='auction'),0)
    + COALESCE((SELECT SUM(value) FROM ox_plates WHERE owner=p.tg_id),0) AS capital,
  p.buys + p.sells AS deals, p.vol_bought + p.vol_sold AS volume
  FROM ox_players p`;
const CATS = { balance: 'balance', capital: 'capital', deals: 'deals', volume: 'volume', best: 'best', plates: 'plates', wins: 'wins' };

const plateOut = (r) => ({ id: r.id, c: r.c, d: r.d, s: r.s, sp: r.sp || null, t: r.tier, r: r.region, tg: safeJson(r.tags), v: r.value, state: r.state });
function safeJson(s) { try { const a = JSON.parse(s); return Array.isArray(a) ? a : []; } catch { return []; } }
const minBid = (l) => (l.bid > 0 ? l.bid + Math.max(1, Math.ceil(l.bid / 20)) : l.price);

async function myStats(d, id) { return d.prepare(STATS_SQL + ' WHERE p.tg_id=?').bind(id).first(); }
const publicStats = (r) => ({
  id: r.id, name: r.name, balance: r.balance, capital: r.capital, plates: r.plates, plates_value: r.plates_value, best: r.best,
  buys: r.buys, sells: r.sells, deals: r.deals, vol_bought: r.vol_bought, vol_sold: r.vol_sold, volume: r.volume, wins: r.wins, mints: r.mints, since: r.created_at,
});

/* ---------- завершення аукціонів (ідемпотентне) ---------- */
export async function settleListing(d, lid, now) {
  const tok = rid();
  const T = 'WHERE id=? AND token=?';
  await d.batch([
    d.prepare("UPDATE ox_listings SET status=CASE WHEN bidder IS NOT NULL THEN 'sold' ELSE 'expired' END, buyer=bidder, final=bid, closed=?, token=? WHERE id=? AND status='open' AND kind='auction' AND ends<=?")
      .bind(now, tok, lid, now),
    d.prepare(`UPDATE ox_plates SET owner=COALESCE((SELECT buyer FROM ox_listings ${T}),owner), state='owned', ltoken=NULL WHERE id=(SELECT plate_id FROM ox_listings ${T})`)
      .bind(lid, tok, lid, tok),
    d.prepare(`UPDATE ox_players SET balance=balance+(SELECT final-(final*${CFG.FEE_PCT})/100 FROM ox_listings ${T}), sells=sells+1, vol_sold=vol_sold+(SELECT final FROM ox_listings ${T}) WHERE tg_id=(SELECT seller FROM ox_listings ${T} AND status='sold')`)
      .bind(lid, tok, lid, tok, lid, tok),
    d.prepare(`UPDATE ox_players SET buys=buys+1, vol_bought=vol_bought+(SELECT final FROM ox_listings ${T}), auctions_won=auctions_won+1 WHERE tg_id=(SELECT buyer FROM ox_listings ${T} AND status='sold')`)
      .bind(lid, tok, lid, tok),
    d.prepare(`INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT seller, final-(final*${CFG.FEE_PCT})/100, 'sale', id, ? FROM ox_listings ${T} AND status='sold'`).bind(now, lid, tok),
    d.prepare(`INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT 0, (final*${CFG.FEE_PCT})/100, 'fee', id, ? FROM ox_listings ${T} AND status='sold'`).bind(now, lid, tok),
    d.prepare(`INSERT INTO ox_inbox(tg_id,kind,amount,plate_id,ref,claimable,claimed,ts) SELECT seller,'sale', final-(final*${CFG.FEE_PCT})/100, plate_id, id, 0, 1, ? FROM ox_listings ${T} AND status='sold'`).bind(now, lid, tok),
    d.prepare(`INSERT INTO ox_inbox(tg_id,kind,amount,plate_id,ref,claimable,claimed,ts) SELECT buyer,'auction_won', final, plate_id, id, 0, 1, ? FROM ox_listings ${T} AND status='sold'`).bind(now, lid, tok),
    d.prepare(`INSERT INTO ox_inbox(tg_id,kind,amount,plate_id,ref,claimable,claimed,ts) SELECT seller,'plate_returned', 0, plate_id, id, 0, 1, ? FROM ox_listings ${T} AND status='expired'`).bind(now, lid, tok),
  ]);
}
export async function settleDue(d, now, limit = 25) {
  const rows = await d.prepare("SELECT id FROM ox_listings WHERE status='open' AND kind='auction' AND ends<=? LIMIT ?").bind(now, limit).all();
  for (const r of rows.results || []) await settleListing(d, r.id, now);
}

/* ---------- обробники ---------- */
const H = {};

H.me = async ({ d, user }) => {
  const s = await myStats(d, user.id);
  const unread = await d.prepare('SELECT COUNT(*) AS n FROM ox_inbox WHERE tg_id=? AND claimable=1 AND claimed=0').bind(user.id).first();
  return { me: { ...publicStats(s), inbox: s.inbox, reserved: s.reserved, claimable_count: unread.n },
    cfg: { start: CFG.START_BALANCE, mint_cost: CFG.MINT_COST, fee_pct: CFG.FEE_PCT, max_plates: CFG.MAX_PLATES, max_open: CFG.MAX_OPEN_LISTINGS,
      prices: ONLINE_PRICES, quote_ttl_ms: CFG.QUOTE_TTL_MS, import_fee_pct: CFG.IMPORT_FEE_PCT, import_max_tier: CFG.IMPORT_MAX_TIER, import_per_day: CFG.IMPORT_PER_DAY } };
};

H.plates = async ({ d, user }) => {
  const rows = await d.prepare(`SELECT p.*, l.id AS lid, l.kind AS lkind, l.price AS lprice, l.bid AS lbid, l.bids AS lbids, l.ends AS lends
    FROM ox_plates p LEFT JOIN ox_listings l ON l.plate_id=p.id AND l.status='open'
    WHERE p.owner=? ORDER BY p.value DESC, p.minted_at DESC LIMIT 200`).bind(user.id).all();
  return { plates: (rows.results || []).map((r) => ({ ...plateOut(r),
    listing: r.lid ? { id: r.lid, kind: r.lkind, price: r.lprice, bid: r.lbid, bids: r.lbids, ends: r.lends } : null })) };
};

// ---- Ціна випадкового регіону: сервер кидає жереб, показує ціну і підписує її. Мінт «за ціною з підпису» одноразовий. ----
const b64 = (u8) => btoa(String.fromCharCode(...u8)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function quoteKey(env) { return hmac(enc.encode('ox-quote-v1'), enc.encode(String(env.BOT_TOKEN || ''))); }
async function signQuote(env, obj) {
  const body = b64(enc.encode(JSON.stringify(obj))), sig = b64(await hmac(await quoteKey(env), enc.encode(body)));
  return body + '.' + sig;
}
async function readQuote(env, tok) {
  if (typeof tok !== 'string' || tok.length > 400 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(tok)) return null;
  const [body, sig] = tok.split('.');
  const good = b64(await hmac(await quoteKey(env), enc.encode(body)));
  if (!safeEq(good, sig)) return null;
  try { return JSON.parse(new TextDecoder().decode(unb64(body))); } catch { return null; }
}
H.quote = async ({ user, now, env }) => {
  const code = rollCode(), price = priceOf(ONLINE_PRICES, code, false);
  const q = { u: user.id, c: code, p: price, n: rid(), e: now + CFG.QUOTE_TTL_MS };
  return { code, region: regionOfCode(code), region_name: REGIONS[regionOfCode(code)].n, price, expires: q.e, quote: await signQuote(env, q) };
};

// Створення онлайн-номера. Три способи, ціну завжди рахує сервер:
//  {code:'KA'}  — код обрано вручну (ціна pick);  {quote:'…'} — випадковий код з показаною ціною (одноразово);
//  {}           — випадковий код ТІЛЬКИ серед тих, що коштують звичайну ціну випадкового (несподіваних витрат немає).
H.mint = async ({ d, user, now, body, env }) => {
  let code = null, cost, ref = null;
  if (body.quote != null) {
    const q = await readQuote(env, body.quote);
    if (!q || q.u !== user.id || !Number.isSafeInteger(q.p) || regionOfCode(q.c) < 0) fail(400, 'bad_quote');
    if (q.e < now) fail(409, 'quote_expired');
    const cur = priceOf(ONLINE_PRICES, q.c, false);
    if (cur !== q.p) fail(409, 'price_changed', { price: cur });
    code = q.c; cost = cur; ref = 'q:' + q.n;
  } else if (body.code != null) {
    if (typeof body.code !== 'string' || regionOfCode(body.code) < 0) fail(400, 'bad_region');
    code = body.code; cost = priceOf(ONLINE_PRICES, code, true);
  } else {
    for (let i = 0; i < 200 && code === null; i++) { const c = rollCode(); if (priceOf(ONLINE_PRICES, c, false) === ONLINE_PRICES.randomDefault) code = c; }
    if (code === null) fail(503, 'try_again');
    cost = ONLINE_PRICES.randomDefault;
  }
  const forced = code;   // код фіксується завжди, щоб випадковий мінт не міг потрапити на дорогий код за звичайну ціну
  for (let attempt = 0; attempt < 6; attempt++) {
    const g = makeOnlinePlate(undefined, forced === null ? undefined : forced), pid = 'p_' + rid();
    try {
      await d.batch([
        d.prepare("INSERT INTO ox_plates(id,owner,c,d,s,sp,tier,region,tags,value,state,minted_at) SELECT ?,?,?,?,?,?,?,?,?,?,'owned',? WHERE (SELECT COUNT(*) FROM ox_plates WHERE owner=?)<?")
          .bind(pid, user.id, g.c, g.d, g.s, g.sp, g.t, g.r, JSON.stringify(g.tg), g.v, now, user.id, CFG.MAX_PLATES),
        d.prepare('UPDATE ox_players SET balance=balance-?, mints=mints+1 WHERE tg_id=? AND EXISTS(SELECT 1 FROM ox_plates WHERE id=?)')
          .bind(cost, user.id, pid),
        d.prepare("INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT ?,?,'mint',?,? WHERE EXISTS(SELECT 1 FROM ox_plates WHERE id=?)")
          .bind(user.id, -cost, ref || pid, now, pid),
      ]);
    } catch (e) {
      const m = String((e && e.message) || e);
      if (/CHECK constraint/i.test(m)) fail(402, 'insufficient_funds', { price: cost });
      if (/UNIQUE constraint/i.test(m) && /ox_ledger/i.test(m)) fail(409, 'quote_used');
      if (/UNIQUE constraint/i.test(m) && /ox_plates/i.test(m)) continue;
      throw e;
    }
    const row = await d.prepare('SELECT * FROM ox_plates WHERE id=?').bind(pid).first();
    if (!row) fail(409, 'garage_full', { max: CFG.MAX_PLATES });
    return { plate: plateOut(row), cost };
  }
  fail(503, 'try_again');
};

// Перенос номера з локального гаража в онлайн. Сервер НЕ може перевірити, що номер справді був у гравця,
// тому: оцінку робить лише сервер, дозволені тільки номери до IMPORT_MAX_TIER, є добовий ліміт і плата,
// а клієнтський ключ op робить повтор запиту безпечним (повторне надсилання не списує гроші вдруге).
H.import = async ({ d, user, now, body }) => {
  const op = body.op;
  if (typeof op !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(op)) fail(400, 'bad_request');
  // Ідентифікатор номера детермінований (гравець + op): повтор знаходить результат навіть після того, як номер перепродано.
  const pid = 'i_' + Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(user.id + ':' + op))).slice(0, 12), (x) => x.toString(16).padStart(2, '0')).join('');
  const done = async () => {
    const r = await d.prepare('SELECT * FROM ox_plates WHERE id=?').bind(pid).first();
    return r ? { plate: plateOut(r), fee: Math.max(1, Math.ceil(r.value * CFG.IMPORT_FEE_PCT / 100)), replay: true } : null;
  };
  const prior = await done(); if (prior) return prior;
  const ap = appraise(body.c, body.d, body.s, body.sp);
  if (!ap) fail(400, 'bad_plate');
  if (ap.t > CFG.IMPORT_MAX_TIER) fail(400, 'too_rare', { max_tier: CFG.IMPORT_MAX_TIER });
  const fee = Math.max(1, Math.ceil(ap.v * CFG.IMPORT_FEE_PCT / 100));
  const since = now - 86400000;
  try {
    await d.batch([
      d.prepare("INSERT INTO ox_plates(id,owner,c,d,s,sp,tier,region,tags,value,state,origin,op,minted_at) SELECT ?,?,?,?,?,?,?,?,?,?,'owned','import',?,? WHERE (SELECT COUNT(*) FROM ox_plates WHERE owner=?)<? AND (SELECT COUNT(*) FROM ox_ledger WHERE tg_id=? AND kind='import' AND ts>?)<?")
        .bind(pid, user.id, ap.c, ap.d, ap.s, ap.sp, ap.t, ap.r, JSON.stringify(ap.tg), ap.v, op, now, user.id, CFG.MAX_PLATES, user.id, since, CFG.IMPORT_PER_DAY),
      d.prepare('UPDATE ox_players SET balance=balance-? WHERE tg_id=? AND EXISTS(SELECT 1 FROM ox_plates WHERE id=?)').bind(fee, user.id, pid),
      d.prepare("INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT ?,?,'import',?,? WHERE EXISTS(SELECT 1 FROM ox_plates WHERE id=?)").bind(user.id, -fee, op, now, pid),
    ]);
  } catch (e) {
    const m = String((e && e.message) || e);
    if (/CHECK constraint/i.test(m)) fail(402, 'insufficient_funds', { fee });
    if (/UNIQUE constraint/i.test(m)) { const again = await done(); if (again) return again; fail(409, 'plate_exists'); }
    throw e;
  }
  const row = await d.prepare('SELECT * FROM ox_plates WHERE id=?').bind(pid).first();
  if (!row) {
    const n1 = await d.prepare('SELECT COUNT(*) AS n FROM ox_plates WHERE owner=?').bind(user.id).first();
    if (n1.n >= CFG.MAX_PLATES) fail(409, 'garage_full', { max: CFG.MAX_PLATES });
    fail(429, 'import_limit', { per_day: CFG.IMPORT_PER_DAY });
  }
  return { plate: plateOut(row), fee };
};

// Реєстр переносів: коди номерів, які ЦЕЙ гравець колись переніс з локальної гри онлайн (також якщо номер потім продано).
// Лише читання. Клієнт використовує його, щоб імпорт старого збереження (на іншому пристрої) не повертав такі номери в локальний гараж.
H.imported = async ({ d, user }) => {
  const rows = await d.prepare(`SELECT DISTINCT q.c AS c, q.d AS d, q.s AS s FROM ox_ledger l JOIN ox_plates q ON q.op=l.ref AND q.origin='import'
    WHERE l.tg_id=? AND l.kind='import' LIMIT 2000`).bind(user.id).all();
  return { codes: (rows.results || []).map((r) => r.c + r.d + r.s) };
};

H.listings = async ({ d, user, now }) => {
  await settleDue(d, now);
  const rows = await d.prepare(`SELECT l.id,l.kind,l.price,l.bid,l.bidder,l.bids,l.ends,l.seller,l.created,
      p.id AS pid,p.c,p.d,p.s,p.sp,p.tier,p.region,p.tags,p.value,p.state, ps.name AS seller_name
    FROM ox_listings l JOIN ox_plates p ON p.id=l.plate_id JOIN ox_players ps ON ps.tg_id=l.seller
    WHERE l.status='open' AND (l.kind='fixed' OR l.ends>?) ORDER BY l.created DESC LIMIT 100`).bind(now).all();
  return { now, listings: (rows.results || []).map((r) => ({
    id: r.id, kind: r.kind, price: r.price, bid: r.bid, bids: r.bids, ends: r.ends, min_bid: minBid(r),
    mine: r.seller === user.id, leading: r.bidder === user.id, seller: r.seller_name,
    plate: plateOut({ id: r.pid, c: r.c, d: r.d, s: r.s, sp: r.sp, tier: r.tier, region: r.region, tags: r.tags, value: r.value, state: r.state }) })) };
};

H.list = async ({ d, user, now, body }) => {
  const { plate_id: pid, kind, price, hours } = body;
  if (!isId(pid) || (kind !== 'fixed' && kind !== 'auction') || !isInt(price, 1, CFG.MAX_PRICE)) fail(400, 'bad_request');
  if (kind === 'auction' && !HOURS.includes(hours)) fail(400, 'bad_request');
  const plate = await d.prepare('SELECT id,owner,state FROM ox_plates WHERE id=?').bind(pid).first();
  if (!plate || plate.owner !== user.id) fail(404, 'not_found');
  if (plate.state !== 'owned') fail(409, 'already_listed');
  const open = await d.prepare("SELECT COUNT(*) AS n FROM ox_listings WHERE seller=? AND status='open'").bind(user.id).first();
  if (open.n >= CFG.MAX_OPEN_LISTINGS) fail(409, 'too_many_listings', { max: CFG.MAX_OPEN_LISTINGS });
  const tok = rid(), lid = 'l_' + rid();
  try {
    await d.batch([
      // Ліміт перевіряється всередині самої атомарної операції, тому паралельні запити не можуть його обійти.
      d.prepare("UPDATE ox_plates SET state='listed', ltoken=? WHERE id=? AND owner=? AND state='owned' AND (SELECT COUNT(*) FROM ox_listings WHERE seller=? AND status='open')<?")
        .bind(tok, pid, user.id, user.id, CFG.MAX_OPEN_LISTINGS),
      d.prepare("INSERT INTO ox_listings(id,plate_id,seller,kind,price,ends,status,created) SELECT ?,?,?,?,?,?,'open',? FROM ox_plates WHERE id=? AND ltoken=?")
        .bind(lid, pid, user.id, kind, price, kind === 'auction' ? now + hours * 3600000 : 0, now, pid, tok),
    ]);
  } catch (e) {
    if (/UNIQUE constraint/i.test(String((e && e.message) || e))) fail(409, 'already_listed');
    throw e;
  }
  const row = await d.prepare('SELECT id FROM ox_listings WHERE id=?').bind(lid).first();
  if (!row) {
    const cnt = await d.prepare("SELECT COUNT(*) AS n FROM ox_listings WHERE seller=? AND status='open'").bind(user.id).first();
    if (cnt.n >= CFG.MAX_OPEN_LISTINGS) fail(409, 'too_many_listings', { max: CFG.MAX_OPEN_LISTINGS });
    fail(409, 'already_listed');
  }
  return { listing_id: lid };
};

H.cancel = async ({ d, user, now, body }) => {
  const lid = body.listing_id;
  if (!isId(lid)) fail(400, 'bad_request');
  const l = await d.prepare('SELECT * FROM ox_listings WHERE id=?').bind(lid).first();
  if (!l || l.seller !== user.id) fail(404, 'not_found');
  if (l.status !== 'open') fail(409, 'listing_closed');
  if (l.kind === 'auction' && l.bids > 0) fail(409, 'has_bids');
  const tok = rid();
  await d.batch([
    d.prepare("UPDATE ox_listings SET status='cancelled', closed=?, token=? WHERE id=? AND seller=? AND status='open' AND (kind='fixed' OR bids=0)").bind(now, tok, lid, user.id),
    d.prepare("UPDATE ox_plates SET state='owned', ltoken=NULL WHERE id=(SELECT plate_id FROM ox_listings WHERE id=? AND token=?)").bind(lid, tok),
  ]);
  const after = await d.prepare('SELECT token FROM ox_listings WHERE id=?').bind(lid).first();
  if (!after || after.token !== tok) fail(409, 'listing_closed');
  return { cancelled: true };
};

H.buy = async ({ d, user, now, body }) => {
  const lid = body.listing_id;
  if (!isId(lid)) fail(400, 'bad_request');
  const l = await d.prepare('SELECT * FROM ox_listings WHERE id=?').bind(lid).first();
  if (!l) fail(404, 'not_found');
  if (l.seller === user.id) fail(400, 'own_listing');
  if (l.kind !== 'fixed') fail(400, 'not_fixed');
  if (l.status !== 'open') fail(409, 'listing_closed');
  const tok = rid(), T = 'WHERE id=? AND token=?', F = CFG.FEE_PCT;
  try {
    await d.batch([
      d.prepare("UPDATE ox_listings SET status='sold', buyer=?, final=price, closed=?, token=? WHERE id=? AND status='open' AND kind='fixed' AND seller<>?")
        .bind(user.id, now, tok, lid, user.id),
      d.prepare(`UPDATE ox_players SET balance=balance-(SELECT final FROM ox_listings ${T}), buys=buys+1, vol_bought=vol_bought+(SELECT final FROM ox_listings ${T}) WHERE tg_id=? AND EXISTS(SELECT 1 FROM ox_listings ${T})`)
        .bind(lid, tok, lid, tok, user.id, lid, tok),
      d.prepare(`UPDATE ox_players SET balance=balance+(SELECT final-(final*${F})/100 FROM ox_listings ${T}), sells=sells+1, vol_sold=vol_sold+(SELECT final FROM ox_listings ${T}) WHERE tg_id=(SELECT seller FROM ox_listings ${T})`)
        .bind(lid, tok, lid, tok, lid, tok),
      d.prepare(`UPDATE ox_plates SET owner=?, state='owned', ltoken=NULL WHERE id=(SELECT plate_id FROM ox_listings ${T})`).bind(user.id, lid, tok),
      d.prepare(`INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT ?, -final, 'buy', id, ? FROM ox_listings ${T}`).bind(user.id, now, lid, tok),
      d.prepare(`INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT seller, final-(final*${F})/100, 'sale', id, ? FROM ox_listings ${T}`).bind(now, lid, tok),
      d.prepare(`INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT 0, (final*${F})/100, 'fee', id, ? FROM ox_listings ${T}`).bind(now, lid, tok),
      d.prepare(`INSERT INTO ox_inbox(tg_id,kind,amount,plate_id,ref,claimable,claimed,ts) SELECT seller,'sale', final-(final*${F})/100, plate_id, id, 0, 1, ? FROM ox_listings ${T}`).bind(now, lid, tok),
    ]);
  } catch (e) {
    if (/CHECK constraint/i.test(String((e && e.message) || e))) fail(402, 'insufficient_funds');
    throw e;
  }
  const after = await d.prepare('SELECT token,final FROM ox_listings WHERE id=?').bind(lid).first();
  if (!after || after.token !== tok) fail(409, 'listing_closed');
  const plate = await d.prepare('SELECT * FROM ox_plates WHERE id=?').bind(l.plate_id).first();
  return { bought: true, paid: after.final, plate: plateOut(plate) };
};

H.bid = async ({ d, user, now, body }) => {
  const lid = body.listing_id, amount = body.amount;
  if (!isId(lid) || !isInt(amount, 1, CFG.MAX_PRICE)) fail(400, 'bad_request');
  const l = await d.prepare('SELECT * FROM ox_listings WHERE id=?').bind(lid).first();
  if (!l) fail(404, 'not_found');
  if (l.seller === user.id) fail(400, 'own_listing');
  if (l.kind !== 'auction') fail(400, 'not_auction');
  if (l.status !== 'open' || l.ends <= now) fail(409, 'listing_closed');
  const need = minBid(l);
  if (amount < need) fail(400, 'bid_too_low', { min_bid: need });
  const tok = rid(), T = 'WHERE id=? AND token=?';
  try {
    await d.batch([
      d.prepare(`UPDATE ox_listings SET pbid=bid, pbidder=bidder, bid=?, bidder=?, bids=bids+1, token=?
        WHERE id=? AND status='open' AND kind='auction' AND ends>? AND seller<>? AND ?>=(CASE WHEN bid>0 THEN bid+MAX(1,(bid+19)/20) ELSE price END)`)
        .bind(amount, user.id, tok, lid, now, user.id, amount),
      d.prepare(`UPDATE ox_players SET balance=balance-? WHERE tg_id=? AND EXISTS(SELECT 1 FROM ox_listings ${T})`).bind(amount, user.id, lid, tok),
      d.prepare(`INSERT INTO ox_inbox(tg_id,kind,amount,plate_id,ref,claimable,claimed,ts) SELECT pbidder,'bid_refund', pbid, plate_id, id||':'||bids, 1, 0, ? FROM ox_listings ${T} AND pbidder IS NOT NULL AND pbid>0`).bind(now, lid, tok),
      d.prepare(`INSERT INTO ox_bids(listing_id,bidder,amount,ts) SELECT id, bidder, bid, ? FROM ox_listings ${T}`).bind(now, lid, tok),
      d.prepare(`INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT bidder, -bid, 'bid', id||':'||bids, ? FROM ox_listings ${T}`).bind(now, lid, tok),
    ]);
  } catch (e) {
    if (/CHECK constraint/i.test(String((e && e.message) || e))) fail(402, 'insufficient_funds');
    throw e;
  }
  const after = await d.prepare('SELECT token,bid,bids FROM ox_listings WHERE id=?').bind(lid).first();
  if (!after || after.token !== tok) {
    const cur = await d.prepare('SELECT status,ends,bid,price FROM ox_listings WHERE id=?').bind(lid).first();
    if (cur && cur.status === 'open' && cur.ends > now) fail(409, 'outbid', { min_bid: minBid(cur) });
    fail(409, 'listing_closed');
  }
  return { bid: after.bid, bids: after.bids };
};

H.inbox = async ({ d, user, now }) => {
  await settleDue(d, now);
  const rows = await d.prepare(`SELECT i.id,i.kind,i.amount,i.claimable,i.claimed,i.ts,i.plate_id, p.c,p.d,p.s,p.sp,p.tier
    FROM ox_inbox i LEFT JOIN ox_plates p ON p.id=i.plate_id WHERE i.tg_id=? ORDER BY i.id DESC LIMIT 100`).bind(user.id).all();
  const items = (rows.results || []).map((r) => ({ id: r.id, kind: r.kind, amount: r.amount, claimable: !!r.claimable, claimed: !!r.claimed, ts: r.ts,
    plate: r.c ? { c: r.c, d: r.d, s: r.s, sp: r.sp || null, t: r.tier } : null }));
  const sum = await d.prepare('SELECT COALESCE(SUM(amount),0) AS a, COUNT(*) AS n FROM ox_inbox WHERE tg_id=? AND claimable=1 AND claimed=0').bind(user.id).first();
  return { items, unclaimed: sum.a, unclaimed_count: sum.n };
};

H.claim = async ({ d, user, now, body }) => {
  const one = body.id == null ? null : body.id;
  if (one !== null && !isInt(one, 1, Number.MAX_SAFE_INTEGER)) fail(400, 'bad_request');
  const tok = rid();
  await d.batch([
    d.prepare('UPDATE ox_inbox SET claimed=1, claim_token=? WHERE tg_id=? AND claimable=1 AND claimed=0' + (one !== null ? ' AND id=?' : ''))
      .bind(...(one !== null ? [tok, user.id, one] : [tok, user.id])),
    d.prepare('UPDATE ox_players SET balance=balance+(SELECT COALESCE(SUM(amount),0) FROM ox_inbox WHERE tg_id=? AND claim_token=?) WHERE tg_id=? AND EXISTS(SELECT 1 FROM ox_inbox WHERE tg_id=? AND claim_token=?)')
      .bind(user.id, tok, user.id, user.id, tok),
    d.prepare("INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) SELECT tg_id, SUM(amount), 'claim', ?, ? FROM ox_inbox WHERE tg_id=? AND claim_token=? GROUP BY tg_id")
      .bind(tok, now, user.id, tok),
  ]);
  const got = await d.prepare('SELECT COALESCE(SUM(amount),0) AS a, COUNT(*) AS n FROM ox_inbox WHERE tg_id=? AND claim_token=?').bind(user.id, tok).first();
  const me = await d.prepare('SELECT balance FROM ox_players WHERE tg_id=?').bind(user.id).first();
  return { claimed: got.a, count: got.n, balance: me.balance };
};

H.leaderboard = async ({ d, user, url }) => {
  const cat = CATS[url.searchParams.get('cat') || 'balance'];
  if (!cat) fail(400, 'bad_request');
  const rows = await d.prepare(`SELECT * FROM (${STATS_SQL}) ORDER BY ${cat} DESC, id ASC LIMIT 50`).all();
  const me = await myStats(d, user.id);
  const rk = await d.prepare(`SELECT COUNT(*)+1 AS r FROM (${STATS_SQL}) WHERE ${cat} > ?`).bind(me[cat]).first();
  return { cat, rows: (rows.results || []).map((r, i) => ({ rank: i + 1, ...publicStats(r) })), me: { rank: rk.r, value: me[cat] } };
};

H.player = async ({ d, url }) => {
  const pub = url.searchParams.get('id') || '';
  if (!/^u_[A-Za-z0-9]{1,40}$/.test(pub)) fail(400, 'bad_request');
  const s = await d.prepare(STATS_SQL + ' WHERE p.pub=?').bind(pub).first();
  if (!s) fail(404, 'not_found');
  const row = await d.prepare('SELECT tg_id FROM ox_players WHERE pub=?').bind(pub).first();
  const top = await d.prepare('SELECT * FROM ox_plates WHERE owner=? ORDER BY value DESC LIMIT 3').bind(row.tg_id).all();
  let local = null;
  try {   // до міграції 003 таблиці ox_profile може не бути: тоді просто без блоку локальної гри
    const pr = await d.prepare('SELECT loc_json, loc_at, loc_public FROM ox_profile WHERE pub=?').bind(pub).first();
    if (pr && pr.loc_public === 1) local = localOut(pr);
  } catch { local = null; }
  return { player: publicStats(s), top: (top.results || []).map(plateOut), local };
};


/* ---------- профіль і НЕперевірена статистика локальної гри (ox_profile, migrate-003) ----------
   Ці обробники пишуть ЛИШЕ в ox_profile. Баланс, онлайн-номери, лоти, журнал і рейтинг (ox_players/ox_plates/…) вони не чіпають.
   Знімок локальної гри — довільні числа від клієнта: сервер лише перевіряє межі й зберігає з позначкою «не перевірено». */
const LOCAL_FIELDS = { lvl: [1, 1000], ach: [0, 500], gen: [0, 1e8], sold: [0, 1e8], regs: [0, 27], best: [-1, 5], bv: [0, 1e12], cap: [0, 1e13], plates: [0, 1e5], fi: [0, 1e6] };
const LOCAL_CATS = { cap: 'cap', lvl: 'lvl', gen: 'gen', ach: 'ach', bv: 'bv' };
export function sanitizeLocalStats(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(LOCAL_FIELDS)) {
    if (o[k] === undefined) continue;
    if (!isInt(o[k], lo, hi)) return null;
    out[k] = o[k];
  }
  for (const k of Object.keys(o)) if (!(k in LOCAL_FIELDS)) return null;   // невідоме поле = відмова
  return Object.keys(out).length ? out : null;
}
async function ensureProfile(d, user, now) {
  await d.prepare(`INSERT OR IGNORE INTO ox_profile(tg_id,pub,name,username,lang,created_at,updated_at)
    SELECT tg_id, pub, ?, ?, ?, ?, ? FROM ox_players WHERE tg_id=? AND pub IS NOT NULL`).bind(user.name, user.username || null, user.lang || null, now, now, user.id).run();
}
async function refreshOnlineSnapshot(d, user, now) {
  const s = await myStats(d, user.id);
  const imp = await d.prepare("SELECT COUNT(*) AS n FROM ox_ledger WHERE tg_id=? AND kind='import'").bind(user.id).first();
  const st = { balance: s.balance, capital: s.capital, plates: s.plates, best: s.best, deals: s.deals, volume: s.volume, wins: s.wins, mints: s.mints, imports: imp.n };
  await d.prepare('UPDATE ox_profile SET st_json=?, st_at=?, name=?, username=?, lang=?, updated_at=? WHERE tg_id=?')
    .bind(JSON.stringify(st), now, user.name, user.username || null, user.lang || null, now, user.id).run();
  return st;
}
const localOut = (row) => (row && row.loc_json ? { stats: safeObj(row.loc_json), at: row.loc_at, public: !!row.loc_public, verified: false } : null);
function safeObj(s) { try { const o = JSON.parse(s); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; } catch { return {}; } }

H.profile = async ({ d, user, now }) => {
  await ensureProfile(d, user, now);
  const online = await refreshOnlineSnapshot(d, user, now);
  const row = await d.prepare('SELECT pub,name,created_at,loc_json,loc_at,loc_public FROM ox_profile WHERE tg_id=?').bind(user.id).first();
  return { profile: { id: row.pub, name: row.name, since: row.created_at }, online, local: localOut(row) };
};
H.profileLocal = async ({ d, user, now, body }) => {
  const stats = sanitizeLocalStats(body.stats);
  if (!stats) fail(400, 'bad_stats');
  if (body.public !== undefined && typeof body.public !== 'boolean') fail(400, 'bad_request');
  await ensureProfile(d, user, now);
  const row = await d.prepare('SELECT loc_at, loc_public FROM ox_profile WHERE tg_id=?').bind(user.id).first();
  if (row.loc_at && now - row.loc_at < CFG.LOCAL_SNAPSHOT_MIN_MS) fail(429, 'too_fast');
  const pub = body.public === undefined ? row.loc_public : (body.public ? 1 : 0);
  await d.prepare('UPDATE ox_profile SET loc_json=?, loc_at=?, loc_public=?, updated_at=? WHERE tg_id=?').bind(JSON.stringify(stats), now, pub, now, user.id).run();
  return { local: { stats, at: now, public: !!pub, verified: false } };
};
H.profileLocalClear = async ({ d, user, now }) => {
  await ensureProfile(d, user, now);
  await d.prepare('UPDATE ox_profile SET loc_json=NULL, loc_at=NULL, loc_public=0, updated_at=? WHERE tg_id=?').bind(now, user.id).run();
  return { local: null };
};
H.localboard = async ({ d, url }) => {
  const cat = LOCAL_CATS[url.searchParams.get('cat') || 'cap'];
  if (!cat) fail(400, 'bad_request');
  const rows = await d.prepare(`SELECT pub, name, loc_json, loc_at FROM ox_profile WHERE loc_public=1 AND loc_json IS NOT NULL
    ORDER BY CAST(json_extract(loc_json, '$.${cat}') AS INTEGER) DESC, pub ASC LIMIT 50`).all();
  return { cat, verified: false, rows: (rows.results || []).map((r, i) => ({ rank: i + 1, id: r.pub, name: r.name, stats: safeObj(r.loc_json), at: r.loc_at })) };
};

const ROUTES = {
  'GET me': H.me, 'GET plates': H.plates, 'POST mint': H.mint, 'GET quote': H.quote, 'POST import': H.import, 'GET imported': H.imported, 'GET listings': H.listings, 'POST list': H.list,
  'POST cancel': H.cancel, 'POST buy': H.buy, 'POST bid': H.bid, 'GET inbox': H.inbox, 'POST claim': H.claim,
  'GET leaderboard': H.leaderboard, 'GET player': H.player,
  'GET profile': H.profile, 'POST profile/local': H.profileLocal, 'POST profile/local/clear': H.profileLocalClear, 'GET localboard': H.localboard,
};

export async function handleOx(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/ox/')) return null;
  const cors = corsHeaders(env, request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  try {
    const handler = ROUTES[request.method + ' ' + url.pathname.slice('/api/ox/'.length)];
    if (!handler) fail(404, 'not_found');
    const now = Date.now();
    const user = await authenticate(request, env, now);
    const d = db(env);
    if (!d) fail(500, 'no_db');
    await ensurePlayer(d, user, now);
    let body = {};
    if (request.method === 'POST') {
      const text = await request.text();
      if (text.length > 4096) fail(413, 'too_large');
      if (text) { try { body = JSON.parse(text); } catch { fail(400, 'bad_json'); } }
      if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'bad_json');
    }
    const out = await handler({ d, user, now, body, url, env });
    return send({ ok: true, ...out }, 200, cors);
  } catch (e) {
    if (e instanceof HttpErr) return send({ ok: false, error: e.code, ...e.extra }, e.status, cors);
    console.error('ox error', e && e.stack || e);
    return send({ ok: false, error: 'server_error' }, 500, cors);
  }
}

export async function scheduledOx(env) { await settleDue(db(env), Date.now(), 200); }
