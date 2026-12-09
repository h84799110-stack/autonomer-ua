// Перевірка migrate-002 / відкату / порядку розгортання на копіях старих схем (SQLite-емуляція D1, не справжня D1).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { wrapD1 } from './d1shim.mjs';
import { handleOx } from './ox.js';
const here = (f) => new URL(f, import.meta.url).pathname;
const V2 = new URL('./legacy-v2/', import.meta.url).pathname;   // копія попередньої версії (v2) для перевірки сумісності і відкату
const schemaV2 = fs.readFileSync(V2 + 'schema.sql', 'utf8');
const schemaV1 = schemaV2.replace("  pub          TEXT,\n", '').replace(/-- Публічний[^\n]*\nCREATE UNIQUE INDEX IF NOT EXISTS ox_players_pub[^\n]*\n/, '');
assert.ok(!/pub/.test(schemaV1.split('CREATE TABLE IF NOT EXISTS ox_plates')[0]), 'v1 schema must not contain pub');
const mig1 = fs.readFileSync(here('./migrate-add-pub.sql'), 'utf8'), mig2 = fs.readFileSync(here('./migrate-002-import.sql'), 'utf8'), rb = fs.readFileSync(here('./rollback-002-import.sql'), 'utf8');
const BOT = '1:T';
const init = (id, name) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n'); const sec = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  p.set('hash', crypto.createHmac('sha256', sec).update(dcs).digest('hex')); return p.toString(); };
const mkApi = (handle, db) => async (id, method, path, body) => { const r = await handle(new Request('https://x/api/ox/' + path, { method, headers: { Authorization: 'tma ' + init(id, 'P' + id), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }), { DB: db, BOT_TOKEN: BOT }); return { status: r.status, ...(await r.json()) }; };
const cols = (s, t) => s.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name).sort();
let n = 0; const ok = (m) => console.log('ok', ++n, m);

// "Живі" дані + чужі таблиці, яких міграція торкатися не має
function seed(s, withPub) {
  s.exec(`CREATE TABLE players(id INTEGER PRIMARY KEY, balance INTEGER); INSERT INTO players VALUES(1,5000),(2,4200);
          CREATE TABLE listings(id INTEGER PRIMARY KEY, x TEXT); INSERT INTO listings VALUES(1,'old');
          CREATE TABLE transactions(id INTEGER PRIMARY KEY, x TEXT); INSERT INTO transactions VALUES(1,'t');
          CREATE TABLE bids(id INTEGER PRIMARY KEY, x TEXT); INSERT INTO bids VALUES(1,'b');`);
  const pcol = withPub ? 'pub,' : '', pval = (v) => (withPub ? `'${v}',` : '');
  s.exec(`INSERT INTO ox_players(tg_id,${pcol}name,balance,created_at) VALUES(501,${pval('u_seedA')}'Old A',4000,1),(502,${pval('u_seedB')}'Old B',6000,1);
          INSERT INTO ox_plates(id,owner,c,d,s,sp,tier,region,tags,value,state,minted_at) VALUES('p_old1',501,'AI','4821','KX',NULL,0,1,'[]',20,'owned',1),('p_old2',501,'KA','7777','CE',NULL,2,0,'[]',300,'listed',1),('p_old3',502,'BA','2951','AA',NULL,0,12,'[]',22,'owned',1);
          INSERT INTO ox_listings(id,plate_id,seller,kind,price,status,created) VALUES('l_old1','p_old2',501,'fixed',500,'open',1);
          INSERT INTO ox_ledger(tg_id,delta,kind,ref,ts) VALUES(501,5000,'grant','start',1),(501,-1000,'mint','p_old1',2);`);
}
const snapshot = (s) => JSON.stringify({ pl: s.prepare('SELECT * FROM players').all(), li: s.prepare('SELECT * FROM listings').all(), tr: s.prepare('SELECT * FROM transactions').all(), bi: s.prepare('SELECT * FROM bids').all() });

// A. v2-схема (є pub) → migrate-002
{
  const s = new DatabaseSync(':memory:'); s.exec(schemaV2); seed(s, true); const foreign = snapshot(s), oxBefore = JSON.stringify(s.prepare('SELECT id,owner,c,d,s,tier,value,state FROM ox_plates ORDER BY id').all());
  s.exec(mig2);
  assert.equal(snapshot(s), foreign); ok('A: players/listings/transactions/bids byte-for-byte unchanged by migrate-002');
  assert.equal(JSON.stringify(s.prepare('SELECT id,owner,c,d,s,tier,value,state FROM ox_plates ORDER BY id').all()), oxBefore); assert.ok(s.prepare("SELECT COUNT(*) n FROM ox_plates WHERE origin='mint' AND op IS NULL").get().n === 3); ok('A: existing ox_plates rows preserved, origin defaults to mint, op NULL');
  s.exec('UPDATE ox_plates SET op=NULL'); assert.doesNotThrow(() => s.exec("INSERT INTO ox_plates(id,owner,c,d,s,sp,tier,region,tags,value,state,minted_at) VALUES('p_n1',501,'TA','8001','PP',NULL,0,0,'[]',20,'owned',1),('p_n2',501,'TA','8002','PP',NULL,0,0,'[]',20,'owned',1)")); ok('A: many NULL op values allowed by the partial unique index');
  assert.doesNotThrow(() => s.exec(schemaV2.replace(/^/, '') && fs.readFileSync(here('./schema.sql'), 'utf8'))); ok('A: new schema.sql is idempotent on a migrated DB');
  assert.deepEqual(cols(s, 'ox_plates'), cols((() => { const f = new DatabaseSync(':memory:'); f.exec(fs.readFileSync(here('./schema.sql'), 'utf8')); return f; })(), 'ox_plates')); ok('A: migrated ox_plates has exactly the columns of a fresh install');
  const db = wrapD1(s), api = mkApi(handleOx, db);
  const me = await api(501, 'GET', 'me'); assert.equal(me.me.balance, 4000); assert.equal((await api(501, 'GET', 'plates')).plates.length >= 3, true);
  const buy = await api(502, 'POST', 'buy', { listing_id: 'l_old1' }); assert.equal(buy.status, 200); assert.equal(s.prepare("SELECT owner FROM ox_plates WHERE id='p_old2'").get().owner, 502); ok('A: v3 Worker trades legacy plates/listings on the migrated DB');
  const imp = await api(502, 'POST', 'import', { op: 'mig-op-00001', c: 'BH', d: '4872', s: 'KC' }); assert.equal(imp.status, 200); assert.equal((await api(502, 'POST', 'mint')).status, 200); ok('A: import and mint work after migration');
  // Б. відкат
  const fx = snapshot(s); const plates = s.prepare('SELECT id,owner,c,d,s,tier,value,state FROM ox_plates ORDER BY id').all(), bal = s.prepare('SELECT tg_id,balance FROM ox_players ORDER BY tg_id').all(), led = s.prepare("SELECT COUNT(*) n FROM ox_ledger").get().n;
  s.exec(rb);
  assert.equal(snapshot(s), fx); assert.deepEqual(s.prepare('SELECT id,owner,c,d,s,tier,value,state FROM ox_plates ORDER BY id').all(), plates); assert.deepEqual(s.prepare('SELECT tg_id,balance FROM ox_players ORDER BY tg_id').all(), bal); assert.equal(s.prepare('SELECT COUNT(*) n FROM ox_ledger').get().n, led);
  assert.ok(!cols(s, 'ox_plates').includes('op') && !cols(s, 'ox_plates').includes('origin')); ok('rollback: all plates, balances, ledger and foreign tables intact; origin/op removed');
  const v2 = await import('file://' + V2 + 'ox.js'); const api2 = mkApi(v2.handleOx, db);
  assert.equal((await api2(502, 'GET', 'me')).status, 200); assert.equal((await api2(502, 'POST', 'mint')).status, 200); assert.equal((await api2(502, 'GET', 'plates')).status, 200); ok('rollback: previous (v2) Worker runs on the rolled-back DB');
  assert.equal((await api2(502, 'POST', 'import', { op: 'x' + 'y'.repeat(9), c: 'AA', d: '1111', s: 'KX' })).status, 404); ok('rollback: /import does not exist in the old Worker (expected)');
  assert.doesNotThrow(() => s.exec(rb.replace(/ALTER[^\n]*\n/g, '').replace(/DROP INDEX[^\n]*\n/g, ''))); // повторний запуск лише коментарів безпечний
  assert.throws(() => s.exec(rb), /no such column/i); ok('rollback is NOT re-runnable (second run fails safely, changes nothing)');
}
// B. v1-схема (без pub) → migrate-add-pub → migrate-002
{
  const s = new DatabaseSync(':memory:'); s.exec(schemaV1); seed(s, false);
  s.exec(mig1); s.exec(mig2); const db = wrapD1(s), api = mkApi(handleOx, db);
  const me = await api(501, 'GET', 'me'); assert.match(me.me.id, /^u_/); assert.equal(me.me.balance, 4000); ok('B: v1 DB → both migrations → legacy player gets public id, balance kept');
  assert.ok(s.prepare('SELECT COUNT(*) n FROM ox_players WHERE pub IS NULL').get().n >= 1); ok('B: unseen players get pub lazily on their next request');
}
// В. порядок розгортання: Worker v3 на ще НЕ мігрованій схемі
{
  const s = new DatabaseSync(':memory:'); s.exec(schemaV2); seed(s, true); const db = wrapD1(s), api = mkApi(handleOx, db);
  const before = s.prepare('SELECT balance FROM ox_players WHERE tg_id=501').get().balance, plates = s.prepare('SELECT COUNT(*) n FROM ox_plates').get().n;
  assert.equal((await api(501, 'POST', 'mint')).status, 200); ok('C: mint works with v3 Worker even before migration');
  const r = await api(501, 'POST', 'import', { op: 'pre-mig-0001', c: 'BH', d: '4872', s: 'KC' }); assert.equal(r.status, 500);
  assert.equal(s.prepare('SELECT COUNT(*) n FROM ox_plates').get().n, plates + 1); assert.equal(s.prepare('SELECT balance FROM ox_players WHERE tg_id=501').get().balance, before - 100); ok('C: /import before migration fails with 500 and changes nothing (atomic). Order: migrate first, then deploy Worker');
}
console.log('MIGRATION PASSED', n);
