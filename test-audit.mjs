// Аудит етапу «Ринок і регіон»: життєвий цикл, підміна даних клієнтом, ліміти. Тести на SQLite-емуляції D1.
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { makeD1 } from './d1shim.mjs';
import { handleOx, CFG } from './ox.js';
const BOT = '123456:TESTTOKEN';
const db = makeD1(new URL('./schema.sql', import.meta.url).pathname);
const env = { DB: db, BOT_TOKEN: BOT };
function init(id, name) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const sec = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  p.set('hash', crypto.createHmac('sha256', sec).update(dcs).digest('hex')); return p.toString();
}
const U = { a: init(8880001, 'Ann'), b: init(8880002, 'Ben'), c: init(8880003, 'Cat') };
async function api(u, method, path, body) {
  const r = await handleOx(new Request('https://x/api/ox/' + path, { method, headers: { Authorization: 'tma ' + U[u], 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, ...(await r.json()) };
}
const bal = async (u) => (await api(u, 'GET', 'me')).me.balance;
const one = (sql, ...a) => db._s.prepare(sql).get(...a);
let n = 0; const ok = (m) => console.log('ok', ++n, m);

// ---- 1. життєвий цикл: перенос → лот → скасування → повернення в ОНЛАЙН-гараж → лот → купівля ----
const imp = await api('a', 'POST', 'import', { op: 'audit-op-0001', c: 'AA', d: '4817', s: 'KX' });
assert.equal(imp.status, 200); const pid = imp.plate.id;
const l1 = await api('a', 'POST', 'list', { plate_id: pid, kind: 'fixed', price: 300 }); assert.equal(l1.status, 200);
assert.equal(one('SELECT state FROM ox_plates WHERE id=?', pid).state, 'listed'); ok('imported plate is listed, state=listed');
assert.equal((await api('b', 'POST', 'cancel', { listing_id: l1.listing_id })).status, 404); ok('another player cannot cancel my lot');
const cx = await api('a', 'POST', 'cancel', { listing_id: l1.listing_id }); assert.equal(cx.status, 200);
const afterCancel = one('SELECT owner,state,ltoken FROM ox_plates WHERE id=?', pid);
assert.equal(afterCancel.owner, 8880001); assert.equal(afterCancel.state, 'owned'); assert.equal(afterCancel.ltoken, null);
assert.ok((await api('a', 'GET', 'plates')).plates.some((p) => p.id === pid && p.state === 'owned')); ok('cancel returns the plate to the ONLINE garage (owned, unlocked)');
assert.equal((await api('a', 'POST', 'cancel', { listing_id: l1.listing_id })).error, 'listing_closed'); ok('second cancel rejected');
const l2 = await api('a', 'POST', 'list', { plate_id: pid, kind: 'fixed', price: 300 }); assert.equal(l2.status, 200); ok('plate can be re-listed after cancel');
const b0 = await bal('b'), a0 = await bal('a');
const buy = await api('b', 'POST', 'buy', { listing_id: l2.listing_id }); assert.equal(buy.status, 200);
assert.equal(await bal('b'), b0 - 300); assert.equal(await bal('a'), a0 + 285); assert.equal(one('SELECT owner FROM ox_plates WHERE id=?', pid).owner, 8880002); ok('buy: buyer -300, seller +285, plate moved');
assert.equal((await api('a', 'POST', 'cancel', { listing_id: l2.listing_id })).error, 'listing_closed'); ok('cannot cancel a sold lot');
assert.equal((await api('a', 'POST', 'list', { plate_id: pid, kind: 'fixed', price: 5 })).status, 404); ok('previous owner cannot list the sold plate');
const sold = one("SELECT COUNT(*) n FROM ox_listings WHERE plate_id=? AND status='open'", pid).n; assert.equal(sold, 0);
// ---- 2. немає жодного шляху з онлайну в локальну економіку ----
for (const [m, path] of [['GET', 'export'], ['POST', 'export'], ['POST', 'tolocal'], ['POST', 'return'], ['POST', 'local'], ['POST', 'withdraw'], ['POST', 'export-plate']]) assert.equal((await api('a', 'POST' === m ? 'POST' : 'GET', path, m === 'POST' ? {} : undefined)).status, 404);
ok('no API route that moves online plates/coins into the local economy');
const cfg = (await api('a', 'GET', 'me')); assert.ok(!('local_coins' in cfg.me)); ok('server has no notion of local coins');
// ---- 3. підміна даних клієнтом ----
const forged = await api('c', 'POST', 'import', { op: 'audit-op-forge1', c: 'KA', d: '3857', s: 'CE', t: 5, tier: 5, v: 9e9, value: 9e9, r: 26, region: 26, balance: 1e9, fee: 0, price: 0, per_day: 1000, limit: 1000, origin: 'mint', state: 'listed', owner: 8880001, id: 'p_forged' });
assert.equal(forged.status, 200); const fp = one('SELECT * FROM ox_plates WHERE op=?', 'audit-op-forge1');
assert.equal(fp.tier, 0); assert.ok(fp.value < 100); assert.equal(fp.region, 0); assert.equal(fp.owner, 8880003); assert.equal(fp.origin, 'import'); assert.equal(fp.state, 'owned'); assert.notEqual(fp.id, 'p_forged');
assert.equal(await bal('c'), 5000 - forged.fee); assert.equal(forged.fee, Math.max(1, Math.ceil(fp.value * 0.4))); ok('import: rarity, value, region, owner, origin, state, fee and balance cannot be forged by the client');
const m1 = await api('c', 'POST', 'mint', { tier: 5, value: 9e9, price: 1, cost: 0, balance: 1e9, owner: 1, sp: 'gov', c: 'AA', d: '0001', s: 'AA' }); assert.equal(m1.status, 200); assert.equal(m1.cost, CFG.MINT_COST); assert.equal(await bal('c'), 5000 - forged.fee - CFG.MINT_COST); ok('mint: client cannot choose rarity, price, plate fields or cost');
for (const bad of [5, true, [], {}, 'ZZ', 'ai', 'AAA']) assert.equal((await api('c', 'POST', 'mint', { code: bad })).error, 'bad_region'); ok('mint: code must be a known region code');
// повтор op з іншими даними не створює нового номера й не списує гроші
const before = await bal('c'); const cnt = one('SELECT COUNT(*) n FROM ox_plates').n;
const reuse = await api('c', 'POST', 'import', { op: 'audit-op-forge1', c: 'BC', d: '9086', s: 'TT' }); assert.equal(reuse.replay, true); assert.equal(reuse.plate.id, fp.id);
assert.equal(await bal('c'), before); assert.equal(one('SELECT COUNT(*) n FROM ox_plates').n, cnt); ok('reusing an op with different plate data returns the original, no new plate, no charge');
const okOther = await api('b', 'POST', 'import', { op: 'audit-op-forge1', c: 'BC', d: '9086', s: 'TT' }); assert.equal(okOther.status, 200); assert.notEqual(okOther.plate.id, fp.id); ok('op keys are scoped per player');
// ліміт переносів: паралельно 7 різних op
U.d = init(8880004, 'Dan'); const burst = await Promise.all(Array.from({ length: 7 }, (_, i) => api('d', 'POST', 'import', { op: 'audit-burst-0' + i, c: 'BH', d: '12' + i + '9', s: 'KC' })));
assert.ok(burst.filter((x) => x.status === 200).length <= CFG.IMPORT_PER_DAY); assert.equal(one("SELECT COUNT(*) n FROM ox_ledger WHERE tg_id=8880004 AND kind='import'").n, burst.filter((x) => x.status === 200).length); ok('7 parallel imports: never more than the daily limit');
// той самий ключ op з кількох паралельних запитів
const same = await Promise.all(Array.from({ length: 5 }, () => api('d', 'POST', 'import', { op: 'audit-same-0001', c: 'BH', d: '3457', s: 'KC' })));
assert.equal(one("SELECT COUNT(*) n FROM ox_plates WHERE op='audit-same-0001'").n <= 1, true); ok('5 parallel requests with one op: at most one plate');
// лоти: некоректні значення
const pl = (await api('b', 'GET', 'plates')).plates[0];
for (const bad of [{ price: 0 }, { price: -5 }, { price: 1.5 }, { price: '100' }, { price: 2e9 }, { price: null }, { kind: 'x', price: 5 }, { kind: 'auction', price: 5, hours: 5 }, { kind: 'auction', price: 5 }, { plate_id: 'p_nope', price: 5 }]) {
  const r = await api('b', 'POST', 'list', { plate_id: pl.id, kind: 'fixed', price: 5, ...bad }); assert.ok(r.status >= 400, JSON.stringify(bad));
}
assert.equal(one("SELECT COUNT(*) n FROM ox_listings WHERE plate_id=? AND status='open'", pl.id).n, 0); ok('list: invalid price/kind/hours/plate rejected, nothing created');
// ---- 4. баланс ніколи не від'ємний, гроші зберігаються ----
const neg = db._s.prepare('SELECT COUNT(*) n FROM ox_players WHERE balance<0').get().n; assert.equal(neg, 0);
const grant = db._s.prepare("SELECT SUM(delta) s FROM ox_ledger WHERE kind='grant'").get().s;
const bals = db._s.prepare('SELECT SUM(balance) s FROM ox_players').get().s, ledg = db._s.prepare("SELECT SUM(delta) s FROM ox_ledger WHERE tg_id<>0 AND kind NOT IN ('fee')").get().s;
assert.equal(bals, ledg); ok('sum of balances == sum of ledger (no money from nowhere), no negative balances');

// ---- 5. повтор перенесення після того, як номер уже перепродано (раніше давало plate_exists → дубль у локальному гаражі)
U.e = init(8880005, 'Eli'); await bal('e');
const st1 = await api('e', 'POST', 'import', { op: 'audit-stale-001', c: 'OA', d: '2486', s: 'HT' }); assert.equal(st1.status, 200);
const stl = await api('e', 'POST', 'list', { plate_id: st1.plate.id, kind: 'fixed', price: 50 }); assert.equal((await api('b', 'POST', 'buy', { listing_id: stl.listing_id })).status, 200);
const e0 = await bal('e'); const st2 = await api('e', 'POST', 'import', { op: 'audit-stale-001', c: 'OA', d: '2486', s: 'HT' });
assert.equal(st2.status, 200); assert.equal(st2.replay, true); assert.equal(st2.plate.id, st1.plate.id); assert.equal(await bal('e'), e0); ok('stale replay: import already done, plate sold on, retry is still a success (no plate_exists, no charge)');
console.log('AUDIT PASSED', n);
