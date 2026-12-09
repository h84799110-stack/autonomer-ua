import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { makeD1 } from './d1shim.mjs';
import { handleOx, settleDue, verifyInitData, CFG } from './ox.js';
import { REGIONS } from './gen.js';
import { ONLINE_PRICES, priceOf, assertPrices } from './prices.js';
const BOT = '123456:TESTTOKEN';
const db = makeD1(new URL('./schema.sql', import.meta.url).pathname);
const env = { DB: db, BOT_TOKEN: BOT };
function init(id, name, dt = 0) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) + dt), query_id: 'q' + id, user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const sec = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  p.set('hash', crypto.createHmac('sha256', sec).update(dcs).digest('hex'));
  return p.toString();
}
const U = { a: init(7770001, 'Alice'), b: init(7770002, 'Bob'), c: init(7770003, 'Carol') };
async function api(u, method, path, body) {
  const r = await handleOx(new Request('https://x/api/ox/' + path, { method, headers: { Authorization: 'tma ' + U[u], 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, ...(await r.json()) };
}
const bal = async (u) => (await api(u, 'GET', 'me')).me.balance;
const total = () => db._s.prepare('SELECT SUM(balance) s FROM ox_players').get().s;
const pend = () => db._s.prepare('SELECT COALESCE(SUM(amount),0) s FROM ox_inbox WHERE claimable=1 AND claimed=0').get().s;
const bidsHeld = () => db._s.prepare("SELECT COALESCE(SUM(bid),0) s FROM ox_listings WHERE status='open' AND kind='auction'").get().s;
const fees = () => db._s.prepare("SELECT COALESCE(SUM(delta),0) s FROM ox_ledger WHERE kind='fee'").get().s;
let n = 0; const ok = (m) => console.log('ok', ++n, m);

// auth
let r = await handleOx(new Request('https://x/api/ox/me'), env); assert.equal(r.status, 401); ok('no auth → 401');
r = await handleOx(new Request('https://x/api/ox/me', { headers: { Authorization: 'tma ' + U.a.replace(/hash=./, 'hash=0') } }), env); assert.equal(r.status, 401); ok('bad hash → 401');
// grant
assert.equal(await bal('a'), 5000); assert.equal(await bal('b'), 5000); assert.equal(await bal('a'), 5000); assert.equal(await bal('c'), 5000); ok('5000 each, grant once');
assert.equal(db._s.prepare("SELECT COUNT(*) n FROM ox_ledger WHERE kind='grant'").get().n, 3); ok('grant ledger once per user');
// mint
let m = await api('a', 'POST', 'mint'); assert.equal(m.status, 200); assert.equal(m.cost, 100); assert.equal(await bal('a'), 4900);
assert.ok(m.plate.v > 0 && m.plate.t >= 0); ok('mint costs 100, server fields');
const pa = m.plate;
const m2 = await api('a', 'POST', 'mint'); const pa2 = m2.plate;
// list fixed + buy
let l = await api('b', 'POST', 'list', { plate_id: pa.id, kind: 'fixed', price: 500 }); assert.equal(l.status, 404); ok('cannot list foreign plate');
l = await api('a', 'POST', 'list', { plate_id: pa.id, kind: 'fixed', price: 1000 }); assert.equal(l.status, 200);
let l2 = await api('a', 'POST', 'list', { plate_id: pa.id, kind: 'fixed', price: 1000 }); assert.equal(l2.status, 409); ok('double list blocked');
let ls = await api('b', 'GET', 'listings'); assert.equal(ls.listings.length, 1); assert.equal(ls.listings[0].mine, false);
assert.equal((await api('a', 'POST', 'buy', { listing_id: l.listing_id })).error, 'own_listing'); ok('own buy blocked');
const before = total();
// concurrent buys by B and C
const [x, y] = await Promise.all([api('b', 'POST', 'buy', { listing_id: l.listing_id }), api('c', 'POST', 'buy', { listing_id: l.listing_id })]);
const wins = [x, y].filter((q) => q.status === 200); assert.equal(wins.length, 1); assert.ok([x, y].some((q) => q.error === 'listing_closed')); ok('concurrent buy: exactly one wins');
const winner = x.status === 200 ? 'b' : 'c', loser = winner === 'b' ? 'c' : 'b';
assert.equal(await bal(winner), 4000); assert.equal(await bal(loser), 5000); assert.equal(await bal('a'), 4900 - 100 + 950); ok('buyer -1000, seller +950 (5% fee)');
assert.equal(total(), before - 50); assert.equal(fees(), 50); ok('money conserved (fee 50)');
const re = await api(winner, 'POST', 'buy', { listing_id: l.listing_id }); assert.equal(re.status, 409); assert.equal(await bal(winner), 4000); ok('repeat buy rejected, no double debit');
assert.equal(db._s.prepare('SELECT owner FROM ox_plates WHERE id=?').get(pa.id).owner, winner === 'b' ? 7770002 : 7770003); ok('plate ownership moved');
// insufficient funds
const big = await api('a', 'POST', 'list', { plate_id: pa2.id, kind: 'fixed', price: 999999 });
const poor = await api('b', 'POST', 'buy', { listing_id: big.listing_id }); assert.equal(poor.error, 'insufficient_funds'); assert.equal(poor.status, 402);
assert.equal(db._s.prepare('SELECT status FROM ox_listings WHERE id=?').get(big.listing_id).status, 'open'); ok('insufficient funds: rolled back, lot still open');
assert.equal((await api('a', 'POST', 'cancel', { listing_id: big.listing_id })).status, 200); ok('cancel fixed returns plate');
// auction
const au = await api('a', 'POST', 'list', { plate_id: pa2.id, kind: 'auction', price: 200, hours: 1 }); assert.equal(au.status, 200);
assert.equal((await api('b', 'POST', 'bid', { listing_id: au.listing_id, amount: 100 })).error, 'bid_too_low');
const bB0 = await bal('b'), bC0 = await bal('c'), tot0 = total();
assert.equal((await api('b', 'POST', 'bid', { listing_id: au.listing_id, amount: 200 })).status, 200); assert.equal(await bal('b'), bB0 - 200); ok('bid reserves funds');
const low = await api('c', 'POST', 'bid', { listing_id: au.listing_id, amount: 205 }); assert.equal(low.error, 'bid_too_low'); assert.equal(low.min_bid, 210);
assert.equal((await api('c', 'POST', 'bid', { listing_id: au.listing_id, amount: 300 })).status, 200); assert.equal(await bal('c'), bC0 - 300);
assert.equal(await bal('b'), bB0 - 200); const inbB = await api('b', 'GET', 'inbox'); assert.equal(inbB.unclaimed, 200); ok('outbid: refund waits in inbox');
assert.equal((await api('a', 'POST', 'cancel', { listing_id: au.listing_id })).error, 'has_bids'); ok('cancel with bids blocked');
assert.equal(total() + pend() + bidsHeld(), tot0); ok('money conserved during auction');
const c1 = await api('b', 'POST', 'claim', {}); assert.equal(c1.claimed, 200); assert.equal(c1.balance, bB0);
const c2 = await api('b', 'POST', 'claim', {}); assert.equal(c2.claimed, 0); assert.equal(await bal('b'), bB0); ok('claim once, idempotent');
const [q1, q2] = await Promise.all([api('b', 'POST', 'claim', {}), api('b', 'POST', 'claim', {})]); assert.equal(await bal('b'), bB0); ok('parallel claim no double payout');
// settle: move time
const aBefore = await bal('a');
db._s.exec(`UPDATE ox_listings SET ends=${Date.now() - 1000} WHERE id='${au.listing_id}'`);
await settleDue(db, Date.now()); await settleDue(db, Date.now());
assert.equal(await bal('a'), aBefore + 285); assert.equal(db._s.prepare('SELECT owner FROM ox_plates WHERE id=?').get(pa2.id).owner, 7770003);
assert.equal(db._s.prepare('SELECT status FROM ox_listings WHERE id=?').get(au.listing_id).status, 'sold'); ok('auction settled once: seller +285, winner owns plate');
// expired auction returns plate
const pc = (await api('c', 'POST', 'mint')).plate; const ex = await api('c', 'POST', 'list', { plate_id: pc.id, kind: 'auction', price: 50, hours: 1 });
db._s.exec(`UPDATE ox_listings SET ends=${Date.now() - 1} WHERE id='${ex.listing_id}'`); await api('a', 'GET', 'listings');
const st = db._s.prepare('SELECT state FROM ox_plates WHERE id=?').get(pc.id).state; assert.equal(st, 'owned'); assert.equal(db._s.prepare('SELECT status FROM ox_listings WHERE id=?').get(ex.listing_id).status, 'expired'); ok('no-bid auction: plate returned');
// bid on ended
const lt = await api('c', 'POST', 'list', { plate_id: pc.id, kind: 'auction', price: 50, hours: 1 });
db._s.exec(`UPDATE ox_listings SET ends=${Date.now() - 1} WHERE id='${lt.listing_id}'`);
assert.equal((await api('b', 'POST', 'bid', { listing_id: lt.listing_id, amount: 60 })).error, 'listing_closed'); ok('bid on ended auction rejected');
// concurrent bids
const pd = (await api('a', 'POST', 'mint')).plate; const au2 = await api('a', 'POST', 'list', { plate_id: pd.id, kind: 'auction', price: 100, hours: 6 });
const t1 = total() + pend() + bidsHeld();
await Promise.all([api('b', 'POST', 'bid', { listing_id: au2.listing_id, amount: 100 }), api('c', 'POST', 'bid', { listing_id: au2.listing_id, amount: 100 })]);
assert.equal(db._s.prepare('SELECT bids FROM ox_listings WHERE id=?').get(au2.listing_id).bids, 1); assert.equal(total() + pend() + bidsHeld(), t1); ok('concurrent equal bids: one accepted, money conserved');
// mint cap/negative
for (const u of ['a', 'b', 'c']) assert.ok((await bal(u)) >= 0);
// leaderboard
const lb = await api('a', 'GET', 'leaderboard?cat=capital'); assert.equal(lb.rows.length, 3); assert.ok(lb.rows[0].capital >= lb.rows[1].capital); ok('leaderboard server data');
assert.equal((await api('a', 'GET', 'leaderboard?cat=evil')).status, 400); ok('leaderboard category whitelisted');
// listing limit & plate cap
assert.equal((await api('a', 'GET', 'plates')).plates.length >= 1, true);
// separate local: client cannot pass balance
const hack = await api('b', 'POST', 'mint', { balance: 999999, tier: 5 }); assert.ok(hack.status === 200 || hack.status === 402); assert.ok((await bal('b')) < 6000); ok('client-supplied balance/tier ignored');

// ---- нові перевірки ----
const TGIDS = /7770001|7770002|7770003|7770005/;
for (const [nm, res] of [['leaderboard', await api('a', 'GET', 'leaderboard?cat=capital')], ['listings', await api('a', 'GET', 'listings')], ['inbox', await api('b', 'GET', 'inbox')], ['me', await api('a', 'GET', 'me')], ['plates', await api('a', 'GET', 'plates')]]) {
  assert.ok(!TGIDS.test(JSON.stringify(res)), 'tg id leaked in ' + nm);
}
ok('no real Telegram IDs in leaderboard/listings/inbox/me/plates');
const lb2 = await api('a', 'GET', 'leaderboard?cat=balance'); const pubB = lb2.rows.find((x) => x.name === 'Bob').id; assert.match(pubB, /^u_/);
const pl = await api('a', 'GET', 'player?id=' + pubB); assert.equal(pl.status, 200); assert.ok(!TGIDS.test(JSON.stringify(pl))); assert.equal(pl.player.name, 'Bob'); ok('profile by public id, no tg id');
assert.equal((await api('a', 'GET', 'player?id=7770002')).status, 400); ok('profile by raw tg id rejected');
assert.equal((await api('a', 'GET', 'me')).me.id, lb2.rows.find((x) => x.name === 'Alice').id); ok('me.id is the same public id');
// auth_date
const future = init(7770004, 'Fut', 3600), past = init(7770004, 'Old', -(CFG.AUTH_MAX_AGE_S + 60)), near = init(7770004, 'Ok', 30);
assert.equal(await verifyInitData(future, BOT), null); assert.equal(await verifyInitData(past, BOT), null); assert.ok(await verifyInitData(near, BOT)); ok('auth_date: future and stale rejected, small skew ok');
U.f = future; assert.equal((await api('f', 'GET', 'me')).status, 401); ok('future auth_date → 401 via API');
// CORS
const pre = await handleOx(new Request('https://x/api/ox/buy', { method: 'OPTIONS', headers: { Origin: 'https://h84799110-stack.github.io', 'Access-Control-Request-Method': 'POST' } }), env);
assert.equal(pre.status, 204); assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'https://h84799110-stack.github.io');
assert.match(pre.headers.get('Access-Control-Allow-Headers'), /Authorization/); assert.match(pre.headers.get('Access-Control-Allow-Headers'), /Content-Type/);
for (const m of ['GET', 'POST', 'OPTIONS']) assert.match(pre.headers.get('Access-Control-Allow-Methods'), new RegExp(m));
ok('CORS preflight: github pages allowed, headers and methods present');
const evil = await handleOx(new Request('https://x/api/ox/me', { headers: { Origin: 'https://evil.example', Authorization: 'tma ' + U.a } }), env);
assert.equal(evil.headers.get('Access-Control-Allow-Origin'), null); ok('foreign origin gets no CORS permission');
const evilPre = await handleOx(new Request('https://x/api/ox/me', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env);
assert.equal(evilPre.headers.get('Access-Control-Allow-Origin'), null);
const okRes = await handleOx(new Request('https://x/api/ox/me', { headers: { Origin: 'https://h84799110-stack.github.io', Authorization: 'tma ' + U.a } }), env);
assert.equal(okRes.status, 200); assert.notEqual(okRes.headers.get('Access-Control-Allow-Origin'), '*'); ok('no wildcard CORS');
const env2 = { ...env, ALLOWED_ORIGINS: 'https://a.example, https://b.example' };
const r2 = await handleOx(new Request('https://x/api/ox/me', { headers: { Origin: 'https://b.example', Authorization: 'tma ' + U.a } }), env2); assert.equal(r2.headers.get('Access-Control-Allow-Origin'), 'https://b.example'); ok('ALLOWED_ORIGINS override works');
// старий рядок без pub
db._s.prepare("INSERT INTO ox_players(tg_id,name,balance,created_at) VALUES(7770009,'Legacy',5000,1)").run();
U.d = init(7770009, 'Legacy'); const lg = await api('d', 'GET', 'me'); assert.match(lg.me.id, /^u_/); assert.equal(lg.me.balance, 5000); ok('legacy row without pub gets a public id, balance kept');
// ліміт активних лотів при паралельних запитах
CFG.MAX_OPEN_LISTINGS = 2; U.e = init(7770005, 'Eve');
const ep = []; for (let i = 0; i < 4; i++) ep.push((await api('e', 'POST', 'mint')).plate);
const res = await Promise.all(ep.map((q) => api('e', 'POST', 'list', { plate_id: q.id, kind: 'fixed', price: 100 })));
assert.equal(res.filter((x) => x.status === 200).length, 2); assert.equal(res.filter((x) => x.error === 'too_many_listings').length, 2);
assert.equal(db._s.prepare("SELECT COUNT(*) n FROM ox_listings WHERE seller=7770005 AND status='open'").get().n, 2);
assert.equal(db._s.prepare("SELECT COUNT(*) n FROM ox_plates WHERE owner=7770005 AND state='owned'").get().n, 2); ok('parallel listing: limit holds, rejected plates stay owned (not stuck)');
CFG.MAX_OPEN_LISTINGS = 10;

// ---- регіон і перенос локального номера ----
U.g = init(7770006, 'Gus'); U.h = init(7770007, 'Hal');
const b0 = await bal('g');
const mr = await api('g', 'POST', 'mint', { code: 'BC' });
assert.equal(mr.status, 200); assert.equal(mr.cost, ONLINE_PRICES.pickDefault); assert.equal(mr.plate.r, 14); assert.equal(mr.plate.c, 'BC'); assert.equal(await bal('g'), b0 - 160); ok('mint with chosen code: plate has that code and its region, cost = pickDefault');
const mr2 = await api('g', 'POST', 'mint'); assert.equal(mr2.cost, CFG.MINT_COST); ok('random mint without quote costs the plain random price');
for (const bad of ['ZZ', 5, 'ai', true, [], {}, 'AAA']) assert.equal((await api('g', 'POST', 'mint', { code: bad })).error, 'bad_region'); ok('invalid code rejected');
const bBefore = await bal('g'); db._s.exec("UPDATE ox_players SET balance=50 WHERE tg_id=7770006");
assert.equal((await api('g', 'POST', 'mint', { code: 'BC' })).error, 'insufficient_funds'); assert.equal(await bal('g'), 50); db._s.exec("UPDATE ox_players SET balance=" + bBefore + " WHERE tg_id=7770006"); ok('code mint without funds: nothing charged');
// import
const commonPlate = { c: 'AA', d: '4817', s: 'KX' };
const i1 = await api('h', 'POST', 'import', { op: 'op-aaaaaaaa-1', ...commonPlate, t: 5, v: 999999, tier: 5 });
assert.equal(i1.status, 200); assert.equal(i1.plate.t, 0); assert.ok(i1.plate.v < 100); assert.equal(await bal('h'), 5000 - i1.fee); assert.equal(i1.fee, Math.max(1, Math.ceil(i1.plate.v * CFG.IMPORT_FEE_PCT / 100))); ok('import: server appraises, client tier/value ignored, fee charged');
const hAfter = await bal('h');
const rep = await api('h', 'POST', 'import', { op: 'op-aaaaaaaa-1', ...commonPlate }); assert.equal(rep.status, 200); assert.equal(rep.replay, true); assert.equal(rep.plate.id, i1.plate.id); assert.equal(await bal('h'), hAfter);
assert.equal(db._s.prepare("SELECT COUNT(*) n FROM ox_ledger WHERE tg_id=7770007 AND kind='import'").get().n, 1); ok('import replay with same op: same plate, no second charge');
const [cpa, cpb] = await Promise.all([api('h', 'POST', 'import', { op: 'op-concurr-1', c: 'BC', d: '4872', s: 'PT' }), api('h', 'POST', 'import', { op: 'op-concurr-1', c: 'BC', d: '4872', s: 'PT' })]);
assert.ok([cpa, cpb].every((x) => x.status === 200)); assert.equal(cpa.plate.id, cpb.plate.id); assert.equal(db._s.prepare("SELECT COUNT(*) n FROM ox_plates WHERE c='BC' AND d='4872'").get().n, 1); ok('parallel import with same op: one plate, one charge');
const dup = await api('g', 'POST', 'import', { op: 'op-dup-0001', ...commonPlate }); assert.equal(dup.error, 'plate_exists'); assert.equal(dup.status, 409); ok('same combination cannot exist twice online');
assert.equal((await api('g', 'POST', 'import', { op: 'short', ...commonPlate })).status, 400); assert.equal((await api('g', 'POST', 'import', { op: 'op-valid-0001', c: 'ZZ', d: '1234', s: 'KX' })).error, 'bad_plate'); assert.equal((await api('g', 'POST', 'import', { op: 'op-valid-0002', c: 'AA', d: '12', s: 'KX' })).error, 'bad_plate'); assert.equal((await api('g', 'POST', 'import', { op: 'op-valid-0003', c: 'AA', d: '1234', s: 'QQ' })).error, 'bad_plate'); assert.equal((await api('g', 'POST', 'import', { op: 'op-valid-0004', c: 'AA', d: '1234', s: 'KX', sp: 'hack' })).error, 'bad_plate'); ok('import validation: op, region code, digits, letters, service key');
const epic = await api('g', 'POST', 'import', { op: 'op-epic-0001', c: 'AA', d: '0001', s: 'KX' }); assert.equal(epic.error, 'too_rare'); const epic2 = await api('g', 'POST', 'import', { op: 'op-epic-0002', c: 'AI', d: '7777', s: 'AI' }); assert.equal(epic2.error, 'too_rare'); ok('import above rare tier rejected');
const spOk = await api('g', 'POST', 'import', { op: 'op-taxi-0001', c: 'AA', d: '5555', s: 'TA', sp: 'taxi' }); assert.equal(spOk.status, 200); assert.equal(spOk.plate.sp, 'taxi'); const spBad = await api('g', 'POST', 'import', { op: 'op-gov-00001', c: 'AA', d: '5556', s: 'TA', sp: 'gov' }); assert.equal(spBad.error, 'too_rare'); ok('service plates: low tiers ok, gov rejected');
// добовий ліміт, навіть якщо номери продані
const lim = init(7770008, 'Lim'); U.i = lim;
const oks = []; for (let k = 0; k < 4; k++) oks.push(await api('i', 'POST', 'import', { op: 'op-limit-000' + k, c: 'KA', d: '10' + k + '7', s: 'CE' }));
assert.equal(oks.filter((x) => x.status === 200).length, CFG.IMPORT_PER_DAY); assert.equal(oks[3].error, 'import_limit'); assert.equal(oks[3].status, 429); ok('daily import limit enforced');
const lp = oks[0].plate; const ll = await api('i', 'POST', 'list', { plate_id: lp.id, kind: 'fixed', price: 5 }); const buyer = await api('g', 'POST', 'buy', { listing_id: ll.listing_id }); assert.equal(buyer.status, 200);
assert.equal((await api('i', 'POST', 'import', { op: 'op-limit-9999', c: 'KA', d: '1999', s: 'CE' })).error, 'import_limit'); ok('selling an imported plate does not reset the daily limit');
// без коштів
db._s.exec("UPDATE ox_players SET balance=0 WHERE tg_id=7770008"); const noMoney = await api('i', 'POST', 'import', { op: 'op-nomoney-01', c: 'TA', d: '9086', s: 'AA' });
assert.ok(['import_limit', 'insufficient_funds'].includes(noMoney.error)); ok('no funds / limit: nothing imported');
// імпортований номер торгується як звичайний
const ip = (await api('h', 'GET', 'plates')).plates.find((x) => x.id === i1.plate.id); assert.ok(ip && ip.state === 'owned'); const il = await api('h', 'POST', 'list', { plate_id: ip.id, kind: 'auction', price: 30, hours: 1 }); assert.equal(il.status, 200); ok('imported plate can be listed on the online market');
assert.equal((await api('h', 'GET', 'me')).cfg.import_per_day, CFG.IMPORT_PER_DAY); ok('cfg exposes import limits');
assert.ok(!TGIDS.test(JSON.stringify(i1)) && !/7770007/.test(JSON.stringify(await api('g', 'GET', 'listings')))); ok('import responses and listings leak no Telegram ID');

// ---- індивідуальні ціни регіонів (онлайн, перевірка на сервері) ----
U.p = init(7770011, 'Pri'); db._s.exec("INSERT INTO ox_players(tg_id,pub,name,balance,created_at) VALUES(7770011,'u_pricetest','Pri',1000000,1)");
const zpb0 = await bal('p');
for (const [code, price] of [['AI', 1000], ['KA', 2000], ['TA', ONLINE_PRICES.pickDefault]]) {
  const r = await api('p', 'POST', 'mint', { code, price: 1, cost: 0, balance: 1e9 }); assert.equal(r.status, 200); assert.equal(r.cost, price); assert.equal(r.plate.c, code);
}
assert.equal(await bal('p'), zpb0 - 1000 - 2000 - ONLINE_PRICES.pickDefault); ok('per-code prices: AI 1000, KA 2000, others pickDefault; client-sent price/cost ignored');
const seen = new Set(); for (let k = 0; k < 40; k++) { const r = await api('p', 'POST', 'mint'); assert.equal(r.cost, ONLINE_PRICES.randomDefault); seen.add(r.plate.c); }
assert.ok(!seen.has('AI') && !seen.has('KA')); ok('plain random mint never lands on a priced code (no surprise cost)');
const zq1 = await api('p', 'GET', 'quote'); assert.equal(zq1.status, 200); assert.equal(zq1.price, priceOf(ONLINE_PRICES, zq1.code, false)); assert.equal(zq1.region_name, REGIONS[zq1.region].n);
const zpb1 = await bal('p'); const zmq = await api('p', 'POST', 'mint', { quote: zq1.quote }); assert.equal(zmq.status, 200); assert.equal(zmq.cost, zq1.price); assert.equal(zmq.plate.c, zq1.code); assert.equal(await bal('p'), zpb1 - zq1.price); ok('quote: shown price is charged exactly, plate has the quoted code');
const again = await api('p', 'POST', 'mint', { quote: zq1.quote }); assert.equal(again.error, 'quote_used'); assert.equal(await bal('p'), zpb1 - zq1.price); ok('quote is single-use, no second charge, no extra plate');
const zq2 = await api('p', 'GET', 'quote'); const [zqa, zqb] = zq2.quote.split('.');
const forgedBody = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(zqa.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString()), p: 1, c: 'AI' })).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
assert.equal((await api('p', 'POST', 'mint', { quote: forgedBody + '.' + zqb })).error, 'bad_quote'); assert.equal((await api('p', 'POST', 'mint', { quote: 'garbage' })).error, 'bad_quote'); assert.equal((await api('p', 'POST', 'mint', { quote: zq2.quote + 'x' })).error, 'bad_quote'); ok('forged/garbled quote rejected');
assert.equal((await api('a', 'POST', 'mint', { quote: zq2.quote })).error, 'bad_quote'); ok("another player cannot use someone else's quote");
const keep = CFG.QUOTE_TTL_MS; CFG.QUOTE_TTL_MS = -1000; const zqe = await api('p', 'GET', 'quote'); CFG.QUOTE_TTL_MS = keep;
assert.equal((await api('p', 'POST', 'mint', { quote: zqe.quote })).error, 'quote_expired'); ok('expired quote rejected');
const zq3 = await api('p', 'GET', 'quote'); const oldDef = ONLINE_PRICES.randomDefault, oldByCode = { ...ONLINE_PRICES.byCode };
ONLINE_PRICES.randomDefault = oldDef + 20; ONLINE_PRICES.byCode = {};
const zpc = await api('p', 'POST', 'mint', { quote: zq3.quote }); const expectChange = priceOf({ ...ONLINE_PRICES, byCode: oldByCode, randomDefault: oldDef }, zq3.code, false) !== priceOf(ONLINE_PRICES, zq3.code, false);
ONLINE_PRICES.randomDefault = oldDef; ONLINE_PRICES.byCode = oldByCode;
assert.equal(zpc.error, expectChange ? 'price_changed' : undefined); ok('price changed between quote and mint: refused, not charged at a different price');
const zq4 = await api('p', 'GET', 'quote'); db._s.exec("UPDATE ox_players SET balance=1 WHERE tg_id=7770011"); const plBefore = db._s.prepare('SELECT COUNT(*) n FROM ox_plates').get().n;
const poorQ = await api('p', 'POST', 'mint', { quote: zq4.quote }); assert.ok(zq4.price === 0 || poorQ.error === 'insufficient_funds'); db._s.exec("UPDATE ox_players SET balance=1000000 WHERE tg_id=7770011");
if (zq4.price > 0) { assert.equal(db._s.prepare('SELECT COUNT(*) n FROM ox_plates').get().n, plBefore); assert.equal((await api('p', 'POST', 'mint', { quote: zq4.quote })).status, 200); } ok('quote with insufficient funds: nothing charged/created, quote still usable after top-up');
assert.deepEqual((await api('a', 'GET', 'me')).cfg.prices, JSON.parse(JSON.stringify(ONLINE_PRICES))); ok('/me exposes the price table used by the server');
const cfgT = { randomDefault: 10, pickDefault: 20, byRegion: { 'Київ': 77 }, byCode: { AI: 5 } };
assert.equal(priceOf(cfgT, 'AI', false), 5); assert.equal(priceOf(cfgT, 'KA', true), 77); assert.equal(priceOf(cfgT, 'TA', false), 77); assert.equal(priceOf(cfgT, 'BC', true), 20); assert.equal(priceOf(cfgT, 'BC', false), 10); assert.equal(priceOf(cfgT, 'ZZ', false), null); ok('priceOf precedence: code > region > default');
for (const bad of [{ ...cfgT, randomDefault: -1 }, { ...cfgT, pickDefault: 1.5 }, { ...cfgT, byCode: { ZZ: 5 } }, { ...cfgT, byRegion: { 'Нема': 5 } }, { ...cfgT, byCode: { AI: -5 } }]) assert.throws(() => assertPrices(bad)); assert.doesNotThrow(() => assertPrices(cfgT)); ok('price config validation (negative, fractional, unknown code/region rejected)');
console.log('ALL PASSED', n);
