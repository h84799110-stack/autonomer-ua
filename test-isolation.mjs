// Локальна (непідтверджена) статистика НЕ впливає на офіційний рейтинг та онлайн-економіку.
// 1) статична перевірка: поля/таблиця локальної статистики згадуються лише в обробниках профілю;
// 2) динамічна: однаковий сценарій (перенос, лот, купівля, аукціон, ставки, завершення, claim) на двох базах —
//    без локальної статистики і з ЕКСТРЕМАЛЬНОЮ опублікованою локальною статистикою — дає ідентичні результати.
// Тест на SQLite-емуляції D1 (НЕ справжня D1).
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { makeD1 } from './d1shim.mjs';
import { handleOx, settleDue } from './ox.js';
let n = 0; const ok = (m) => console.log('ok', ++n, m);

/* ---- 1. статика ---- */
const src = fs.readFileSync(new URL('./ox.js', import.meta.url), 'utf8').split('\n');
const ALLOWED = new Set(['ensureProfile', 'refreshOnlineSnapshot', 'localOut', 'safeObj', 'H.profile', 'H.profileLocal', 'H.profileLocalClear', 'H.localboard', 'H.player', 'sanitizeLocalStats', 'LOCAL_FIELDS', 'LOCAL_CATS']);
let cur = '(top)'; const hits = [];
src.forEach((line, i) => {
  const m = line.match(/^(?:export\s+)?(?:async\s+)?function\s+(\w+)|^(?:const|let)\s+(\w+)\s*=|^(H\.\w+)\s*=/);
  if (m) cur = m[1] || m[2] || m[3];
  if (/loc_json|loc_public|loc_at|ox_profile|st_json/.test(line) && !/^\s*\/\//.test(line)) hits.push([i + 1, cur]);
});
assert.ok(hits.length > 8);
for (const [ln, fn] of hits) assert.ok(ALLOWED.has(fn), `line ${ln}: local-stats/profile table referenced in ${fn}`);
const econ = ['STATS_SQL', 'settleListing', 'settleDue', 'H.me', 'H.plates', 'H.mint', 'H.quote', 'H.import', 'H.listings', 'H.list', 'H.cancel', 'H.buy', 'H.bid', 'H.inbox', 'H.claim', 'H.leaderboard', 'H.imported'];
for (const [ln, fn] of hits) assert.ok(!econ.includes(fn), `economy code ${fn} touches profile data (line ${ln})`);
ok('static: loc_*/ox_profile/st_json are referenced only inside profile handlers (' + [...new Set(hits.map((h) => h[1]))].join(', ') + '); no economy/ranking function touches them');

/* ---- 2. динамічна ---- */
const BOT = '123456:TESTTOKEN';
const init = (id, name) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n'); const sec = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  p.set('hash', crypto.createHmac('sha256', sec).update(dcs).digest('hex')); return p.toString(); };
const IDS = { Ann: 8800001, Ben: 8800002, Cat: 8800003 };
async function scenario(withLocal) {
  const db = makeD1(new URL('./schema.sql', import.meta.url).pathname); const env = { DB: db, BOT_TOKEN: BOT };
  let clock = 1_800_000_000_000; const realNow = Date.now; Date.now = () => clock;
  const api = async (who, method, path, body) => { const r = await handleOx(new Request('https://x/api/ox/' + path, { method, headers: { Authorization: 'tma ' + init(IDS[who], who), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env); return { status: r.status, ...(await r.json()) }; };
  const pubs = {}; for (const w of Object.keys(IDS)) pubs[(await api(w, 'GET', 'me')).me.id] = w;
  const publish = async (extreme) => { if (!withLocal) return; for (const w of Object.keys(IDS)) { clock += 11000; const r = await api(w, 'POST', 'profile/local', { stats: extreme ? { lvl: 1000, ach: 500, gen: 1e8, sold: 1e8, regs: 27, best: 5, bv: 1e12, cap: 1e13, plates: 1e5, fi: 1e6 } : { lvl: 3, cap: 5 }, public: true }); assert.equal(r.status, 200, JSON.stringify(r)); await api(w, 'GET', 'profile'); await api(w, 'GET', 'localboard?cat=cap'); } };
  const out = [];
  await publish(true);
  const a = await api('Ann', 'POST', 'import', { op: 'iso-op-ann-0001', c: 'AA', d: '4817', s: 'KX' }); out.push(['import', a.status, a.fee, a.plate && a.plate.v]);
  const c = await api('Cat', 'POST', 'import', { op: 'iso-op-cat-0001', c: 'BA', d: '2951', s: 'CE' }); out.push(['import', c.status, c.fee, c.plate && c.plate.v]);
  const l1 = await api('Ann', 'POST', 'list', { plate_id: a.plate.id, kind: 'fixed', price: 300 }); out.push(['list', l1.status]);
  const l2 = await api('Cat', 'POST', 'list', { plate_id: c.plate.id, kind: 'auction', price: 50, hours: 1 }); out.push(['list', l2.status]);
  await publish(false);
  const b1 = await api('Ben', 'POST', 'buy', { listing_id: l1.listing_id }); out.push(['buy', b1.status, b1.paid]);
  const bid1 = await api('Ben', 'POST', 'bid', { listing_id: l2.listing_id, amount: 80 }); out.push(['bid', bid1.status, bid1.bid]);
  const bid2 = await api('Ann', 'POST', 'bid', { listing_id: l2.listing_id, amount: 120 }); out.push(['bid', bid2.status, bid2.bid]);
  // mint випадковий (різні номери в різних прогонах), тому в порівняння не входить; H.mint перевірено статично
  clock += 2 * 3600e3; await settleDue(db, clock);
  const inbox = {}; for (const w of Object.keys(IDS)) { const i = await api(w, 'GET', 'inbox'); inbox[w] = i.items.map((x) => [x.kind, x.amount, x.claimable, x.claimed]).sort(); await api(w, 'POST', 'claim', {}); }
  await publish(true);
  const state = {};
  for (const w of Object.keys(IDS)) { const me = (await api(w, 'GET', 'me')).me; state[w] = { balance: me.balance, capital: me.capital, plates: me.plates, best: me.best, buys: me.buys, sells: me.sells, volume: me.volume, wins: me.wins, mints: me.mints }; }
  const boards = {}; for (const cat of ['balance', 'capital', 'deals', 'volume', 'best', 'plates', 'wins']) { const lb = await api('Cat', 'GET', 'leaderboard?cat=' + cat); boards[cat] = { rows: lb.rows.map((r) => [pubs[r.id], r.balance, r.capital, r.plates, r.deals]).sort(), order_by_value: lb.rows.map((r) => r[cat === 'deals' || cat === 'volume' || cat === 'wins' ? (cat === 'deals' ? 'deals' : cat === 'volume' ? 'volume' : 'wins') : cat]), me: lb.me }; }
  const ledger = db._s.prepare("SELECT tg_id,delta,kind FROM ox_ledger ORDER BY tg_id,kind,delta,id").all();
  const plates = db._s.prepare("SELECT c,d,s,owner,value,state FROM ox_plates ORDER BY c,d,s").all();
  const listings = db._s.prepare("SELECT kind,price,bid,bidder,status,final FROM ox_listings ORDER BY kind,price").all();
  Date.now = realNow;
  return JSON.stringify({ out, inbox, state, boards, ledger, plates, listings });
}
const plain = await scenario(false), withLoc = await scenario(true);
if (withLoc !== plain) { const a = JSON.parse(plain), b = JSON.parse(withLoc); for (const k of Object.keys(a)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) console.log('DIFF', k, JSON.stringify(a[k]).slice(0, 700), '\n   vs', JSON.stringify(b[k]).slice(0, 700)); }
assert.equal(withLoc, plain);
const parsed = JSON.parse(plain); assert.ok(parsed.ledger.length > 8 && parsed.out.filter((o) => o[1] === 200).length >= 6, 'scenario must actually run');
ok('dynamic: identical flow (import, list, buy, auction bids, settlement, claim) with EXTREME published local stats (cap 1e13, lvl 1000) vs without — balances, capital, ledger, plates, listings, inbox, all 7 official leaderboards and ranks are byte-identical');
console.log('ISOLATION PASSED', n);
