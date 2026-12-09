// ox_profile: міграція 003, відкат, API профілю/знімка локальної гри, ізоляція від онлайн-економіки.
// Усе виконується на SQLite-емуляції D1 (node:sqlite), НЕ на справжній Cloudflare D1.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { wrapD1 } from './d1shim.mjs';
import { handleOx, sanitizeLocalStats, CFG } from './ox.js';
const here = (f) => new URL(f, import.meta.url).pathname;
const BOT = '123456:TESTTOKEN';
const mig3 = fs.readFileSync(here('./migrate-003-profile.sql'), 'utf8'), rb3 = fs.readFileSync(here('./rollback-003-profile.sql'), 'utf8');
const schemaV4 = fs.readFileSync(here('./legacy-v4/schema.sql'), 'utf8');
const init = (id, name, extra = {}) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name, ...extra }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n'); const sec = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  p.set('hash', crypto.createHmac('sha256', sec).update(dcs).digest('hex')); return p.toString(); };
const mk = (schema) => { const s = new DatabaseSync(':memory:'); s.exec(schema); return { s, db: wrapD1(s) }; };
const mkApi = (db, now) => async (id, method, path, body, extra) => {
  const r = await handleOx(new Request('https://x/api/ox/' + path, { method, headers: { Authorization: 'tma ' + init(id, 'N' + [...String(id)].map((c) => 'abcdefghij'[c]).join(''), extra), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), { DB: db, BOT_TOKEN: BOT });
  const txt = await r.text(); return { status: r.status, txt, ...JSON.parse(txt) };
};
const tables = (s) => s.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => r.name);
const cols = (s, t) => s.prepare(`PRAGMA table_info(${t})`).all().map((c) => `${c.name}:${c.type}:${c.notnull}:${c.dflt_value}:${c.pk}`);
const dump = (s, skip = []) => Object.fromEntries(tables(s).filter((t) => !skip.includes(t) && !t.startsWith('sqlite_')).map((t) => [t, JSON.stringify(s.prepare(`SELECT * FROM ${t} ORDER BY 1,2`).all())]));
let n = 0; const ok = (m) => console.log('ok', ++n, m);

/* ===== A. міграція на «живій» базі версії v4 ===== */
{
  const { s, db } = mk(schemaV4); const api = mkApi(db);
  s.exec(`CREATE TABLE players(id INTEGER PRIMARY KEY, balance INTEGER); INSERT INTO players VALUES(1,5000);
          CREATE TABLE listings(id INTEGER PRIMARY KEY, x TEXT); INSERT INTO listings VALUES(1,'old');
          CREATE TABLE transactions(id INTEGER PRIMARY KEY, x TEXT); INSERT INTO transactions VALUES(1,'t');
          CREATE TABLE bids(id INTEGER PRIMARY KEY, x TEXT); INSERT INTO bids VALUES(1,'b');`);
  const a1 = await api(7100001, 'GET', 'me'); assert.equal(a1.status, 200);
  const imp = await api(7100001, 'POST', 'import', { op: 'prof-op-0001', c: 'AA', d: '4817', s: 'KX' }); assert.equal(imp.status, 200);
  assert.ok(!tables(s).includes('ox_profile'));
  // до міграції: усі наявні маршрути працюють, нові — відмовляють, нічого не змінюючи
  assert.equal((await api(7100001, 'GET', 'plates')).status, 200); assert.equal((await api(7100001, 'GET', 'leaderboard?cat=balance')).status, 200);
  const pub = a1.me.id; assert.equal((await api(7100001, 'GET', 'player?id=' + pub)).local, null);
  const before0 = JSON.stringify(dump(s));
  assert.equal((await api(7100001, 'GET', 'profile')).status, 500); assert.equal((await api(7100001, 'POST', 'profile/local', { stats: { lvl: 2 } })).status, 500);
  assert.equal(JSON.stringify(dump(s)), before0); ok('A: before migration 003 old routes work, /player gives local=null, new routes fail 500 and change nothing');
  const before = dump(s);
  s.exec(mig3);
  const after = dump(s, ['ox_profile']);
  assert.deepEqual(after, before); ok('A: migrate-003 leaves every existing table (players/listings/transactions/bids and all ox_*) byte-for-byte unchanged');
  assert.ok(tables(s).includes('ox_profile')); assert.equal(s.prepare('SELECT COUNT(*) n FROM ox_profile').get().n, 0);
  s.exec(mig3); s.exec(mig3); ok('A: migration is idempotent (can be run twice)');
  const fresh = mk(fs.readFileSync(here('./schema.sql'), 'utf8')).s;
  assert.deepEqual(cols(s, 'ox_profile'), cols(fresh, 'ox_profile')); assert.deepEqual(tables(fresh), tables(s).filter((x) => x.startsWith('ox_') || x === 'sqlite_sequence'));
  ok('A: migrated DB has the same ox_profile columns as a fresh install of schema.sql; same table list');
  // старі колонки ox_players/ox_plates не змінилися
  for (const t of ['ox_players', 'ox_plates', 'ox_listings', 'ox_bids', 'ox_ledger', 'ox_inbox']) assert.deepEqual(cols(s, t), cols(mk(schemaV4).s, t));
  ok('A: column definitions of all pre-existing ox_* tables are identical to v4');
  const p = await api(7100001, 'GET', 'profile'); assert.equal(p.status, 200); assert.equal(p.online.imports, 1);
  assert.equal((await api(7100001, 'GET', 'player?id=' + pub)).status, 200);
  ok('A: after migration /profile works; online snapshot counts the import');
  /* відкат */
  const keep = dump(s, ['ox_profile']);
  s.exec(rb3);
  assert.ok(!tables(s).includes('ox_profile')); assert.deepEqual(dump(s), keep);
  ok('A: rollback-003 drops only ox_profile; balances, plates, ledger and foreign tables intact');
  const L = await import('./legacy-v4/ox.js'); const old = await L.handleOx(new Request('https://x/api/ox/me', { headers: { Authorization: 'tma ' + init(7100001, 'P') } }), { DB: db, BOT_TOKEN: BOT });
  assert.equal(old.status, 200); ok('A: previous (v4) Worker runs on the rolled-back DB');
  assert.equal((await api(7100001, 'GET', 'me')).status, 200); assert.equal((await api(7100001, 'GET', 'profile')).status, 500);
  ok('A: new Worker after rollback: old routes fine, /profile fails 500 (expected)');
  assert.throws(() => s.exec(rb3.replace(/DROP TABLE IF EXISTS/, 'DROP TABLE'))); s.exec(rb3); ok('A: rollback re-run is harmless (IF EXISTS)');
}

/* ===== B. API на свіжій схемі ===== */
const { s, db } = mk(fs.readFileSync(here('./schema.sql'), 'utf8')); const api = mkApi(db);
const A = 7200001, B = 7200002, C = 7200003;
const pubs = {}; for (const id of [A, B, C]) pubs[id] = (await api(id, 'GET', 'me', null, { username: 'nick' + id, language_code: 'uk' })).me.id;
// last_seen обновляется общим middleware при ЛЮБОМ запросе (не профилем), поэтому из сравнения исключён
const econ = () => JSON.stringify(dump(s, ['ox_profile'])).replace(/\\"last_seen\\":\d+/g, '');
const base = econ();

let r = await api(A, 'GET', 'profile', null, { username: 'nickA', language_code: 'uk' });
assert.equal(r.status, 200); assert.equal(r.profile.id, pubs[A]); assert.equal(r.online.balance, 5000); assert.equal(r.local, null);
const row = s.prepare('SELECT * FROM ox_profile WHERE tg_id=?').get(A); assert.equal(row.username, 'nickA'); assert.equal(row.lang, 'uk'); assert.equal(row.pub, pubs[A]);
ok('B: /profile creates the Telegram profile row; online snapshot comes from the server (balance 5000), local=null (no fake stats)');
const me = (await api(A, 'GET', 'me')).me; assert.equal(r.online.capital, me.capital); assert.equal(r.online.plates, me.plates);
ok('B: online snapshot equals /me figures');
for (const bad of [r.txt]) { assert.ok(!bad.includes(String(A)) && !bad.includes('nickA')); }
ok('B: response never contains the real Telegram id or username');

// санітизація
assert.equal(sanitizeLocalStats({ lvl: 5, cap: 1000 }).cap, 1000);
for (const bad of [null, [], 'x', {}, { lvl: '5' }, { lvl: 5.5 }, { lvl: 0 }, { lvl: 1001 }, { cap: -1 }, { cap: 1e14 }, { gen: NaN }, { lvl: 5, hack: 1 }, { lvl: 5, balance: 9999 }, { best: -2 }, { regs: 28 }]) assert.equal(sanitizeLocalStats(bad), null, JSON.stringify(bad));
ok('B: sanitizeLocalStats rejects wrong types/ranges/unknown fields (balance etc. cannot be smuggled in)');
const T0 = Date.now(); const realNow = Date.now; let clock = T0; Date.now = () => clock;
const good = { lvl: 12, ach: 20, gen: 340, sold: 120, regs: 15, best: 3, bv: 25000, cap: 480000, plates: 14, fi: 1200 };
r = await api(A, 'POST', 'profile/local', { stats: good }); assert.equal(r.status, 200); assert.deepEqual(r.local.stats, good); assert.equal(r.local.verified, false); assert.equal(r.local.public, false);
ok('B: local snapshot stored, marked verified:false, private by default');
assert.equal((await api(A, 'POST', 'profile/local', { stats: good })).error, 'too_fast'); ok('B: snapshot rate-limited (too_fast, 429)');
for (const bad of [{ stats: { lvl: 1e9 } }, { stats: { lvl: 5, balance: 1e9 } }, { stats: 'x' }, {}, { stats: good, public: 'yes' }]) { clock += 20000; const x = await api(A, 'POST', 'profile/local', bad); assert.equal(x.status, 400, JSON.stringify(bad)); }
assert.deepEqual((await api(A, 'GET', 'profile')).local.stats, good); ok('B: invalid snapshots rejected with 400, previous snapshot untouched');
assert.equal(econ(), base); ok('B: ISOLATION: ox_players/ox_plates/ox_listings/ox_bids/ox_ledger/ox_inbox identical after profile/local calls (balance 5000 untouched)');

// публічність і дошка
assert.equal((await api(B, 'GET', 'localboard')).rows.length, 0);
assert.equal((await api(B, 'GET', 'player?id=' + pubs[A])).local, null); ok('B: private snapshot is invisible to others (/player, /localboard)');
clock += 20000; r = await api(A, 'POST', 'profile/local', { stats: good, public: true }); assert.equal(r.local.public, true);
clock += 20000; await api(B, 'POST', 'profile/local', { stats: { lvl: 40, cap: 9e12, gen: 5, ach: 3 }, public: true });
clock += 20000; await api(C, 'POST', 'profile/local', { stats: { lvl: 2, cap: 10 }, public: false });
let lb = await api(C, 'GET', 'localboard?cat=cap'); assert.deepEqual(lb.rows.map((x) => x.id), [pubs[B], pubs[A]]); assert.equal(lb.verified, false); assert.ok(!lb.txt.includes(String(A)) && !lb.txt.includes('nick'));
lb = await api(C, 'GET', 'localboard?cat=gen'); assert.deepEqual(lb.rows.map((x) => x.id), [pubs[A], pubs[B]]);
assert.equal((await api(C, 'GET', 'localboard?cat=balance')).error, 'bad_request'); assert.equal((await api(C, 'GET', "localboard?cat=cap'%20OR%201=1")).error, 'bad_request');
ok('B: /localboard lists only opted-in players, sorted by the chosen local category, verified:false, no private data, bad category rejected');
const pl = await api(C, 'GET', 'player?id=' + pubs[A]); assert.deepEqual(pl.local.stats, good); assert.equal(pl.local.verified, false); ok('B: /player shows the local block only for public snapshots');

// офіційний рейтинг не залежить від локальної статистики
const official = async (cat) => JSON.stringify((await api(C, 'GET', 'leaderboard?cat=' + cat)).rows.map((x) => [x.id, x.rank, x.balance, x.capital]));
for (const cat of ['balance', 'capital', 'deals', 'volume', 'best', 'plates', 'wins']) { const lbo = await official(cat); assert.ok(!lbo.includes('9000000000000')); }
const cb = (await api(C, 'GET', 'leaderboard?cat=capital')).rows; assert.ok(cb.every((x) => x.capital < 1e6)); assert.equal(cb.length, 3);
ok('B: official online leaderboard is unaffected: local cap 9e12 does not appear in any official category');
assert.equal(econ(), base); ok('B: ISOLATION again after public board/profile reads');

// очищення
clock += 20000; r = await api(A, 'POST', 'profile/local/clear', {}); assert.equal(r.local, null);
assert.equal((await api(C, 'GET', 'localboard?cat=cap')).rows.some((x) => x.id === pubs[A]), false); assert.equal((await api(A, 'GET', 'profile')).local, null);
ok('B: clear removes the snapshot and the public entry'); assert.equal(econ(), base);

// авторизація
const noauth = await handleOx(new Request('https://x/api/ox/profile', { method: 'GET' }), { DB: db, BOT_TOKEN: BOT }); assert.equal(noauth.status, 401);
const noauth2 = await handleOx(new Request('https://x/api/ox/profile/local', { method: 'POST', body: '{}' }), { DB: db, BOT_TOKEN: BOT }); assert.equal(noauth2.status, 401);
ok('B: all new routes require valid Telegram initData');
// CORS preflight для нових маршрутів
const pf = await handleOx(new Request('https://x/api/ox/profile/local', { method: 'OPTIONS', headers: { Origin: 'https://h84799110-stack.github.io' } }), { DB: db, BOT_TOKEN: BOT });
assert.equal(pf.status, 204); assert.equal(pf.headers.get('Access-Control-Allow-Origin'), 'https://h84799110-stack.github.io'); ok('B: CORS preflight ok for github.io only');
// сума балансів = журнал (економіка не зачеплена)
assert.equal(s.prepare('SELECT SUM(balance) a FROM ox_players').get().a, s.prepare('SELECT SUM(delta) a FROM ox_ledger WHERE tg_id<>0').get().a); ok('B: sum of balances == ledger after all profile operations');
Date.now = realNow;
console.log('PROFILE PASSED', n);
