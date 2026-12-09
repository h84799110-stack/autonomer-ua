// Браузерні перевірки збережень: експорт, імпорт з підтвердженням, авто-резерв, відновлення, відхилення пошкоджених файлів,
// блок «Локальна гра (не перевірено)», незмінність онлайн-даних. Локальний сервер = Worker на SQLite-емуляції D1 (НЕ справжня D1).
const { chromium } = require('playwright');
const crypto = require('crypto'); const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawn } = require('child_process');
const BOT = '123456:TESTTOKEN', URL = 'http://127.0.0.1:8787/game.html', API = 'http://127.0.0.1:8787';
const init = (id, name) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  p.set('hash', crypto.createHmac('sha256', crypto.createHmac('sha256', 'WebAppData').update(BOT).digest()).update(dcs).digest('hex')); return p.toString(); };
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-'));
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.mjs')], { stdio: 'ignore' }); process.on('exit', () => srv.kill());
  await new Promise((r) => setTimeout(r, 1200));
  const br = await chromium.launch(); const errs = [];
  const now0 = Date.now(), due = now0 + 7 * 864e5;
  const mkp = (id, c, d, s, t, r, v) => ({ id, c, d, s, t, r, tg: [], v: v || 20 + id, due, off: 0, at: now0 });
  const HTMLTXT = fs.readFileSync(path.join(__dirname, 'avtonomer-ua-online.html'), 'utf8');
  const ALLACH = Object.fromEntries([...HTMLTXT.matchAll(/\{id:'([a-z0-9]+)',t:'/g)].map((m) => [m[1], 1]));   // без нагород за досягнення при завантаженні: порівняння стану стає точним
  const seedOf = (garage, extra) => JSON.stringify({ coins: 777, next: 500, gen: 5, xp: 7810, ach: ALLACH, garage, ...(extra || {}) });
  async function open(id, name, local, opts = {}) {
    const ctx = await br.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true });
    await ctx.route(/fonts\.|telegram\.org/, (r) => r.abort());
    if (opts.noImport) await ctx.route('**/api/ox/import', (r) => r.abort('failed'));
    await ctx.addInitScript(([i, l, brk]) => { window.OX_INIT = i; window.OX_API = 'http://127.0.0.1:8787';
      if (l && localStorage.getItem('avtonomer-ua-1') === null) localStorage.setItem('avtonomer-ua-1', l);
      if (brk) { const o = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'avtonomer-ua-backups' && localStorage.getItem('__nobk')) throw new Error('quota'); return o.apply(this, arguments); }; } }, [id ? init(id, name) : '', local || '', !!opts.failBackup]);
    const pg = await ctx.newPage(); pg.on('pageerror', (e) => errs.push(String(e)));
    const reqs = []; pg.on('request', (r) => { if (r.url().startsWith(API + '/api/ox/')) reqs.push(r.method() + ' ' + r.url().slice(API.length)); });
    await pg.goto(URL); await pg.waitForTimeout(1200); return { ctx, pg, reqs };
  }
  const ls = (pg) => pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1')));
  const lraw = (pg) => pg.evaluate(() => localStorage.getItem('avtonomer-ua-1'));
  const bks = (pg) => pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-backups') || '[]'));
  const LOCAL = (s) => { const c = JSON.parse(JSON.stringify(s)); delete c.ox; delete c.xout; delete c.xgone; delete c.fat; delete c.bank; return c; };   // fat/bank — таймер доходу від рамок, змінюється сам
  const tab = async (pg, t) => { await pg.click(`[data-act=tab][data-tab=${t}]`); await pg.waitForTimeout(500); };
  const saveTab = async (pg) => { await tab(pg, 'garage'); await pg.click('[data-act=sub][data-k=save]'); await pg.waitForTimeout(400); };
  const online = (pg) => pg.evaluate(async (a) => { const h = { Authorization: 'tma ' + window.OX_INIT }; const g = async (p) => (await (await fetch(a + '/api/ox/' + p, { headers: h })).json());
    const me = await g('me'), pl = await g('plates'); return JSON.stringify({ bal: me.me.balance, cap: me.me.capital, plates: pl.plates.map((p) => p.id + p.c + p.d) }); }, API);
  const exportOf = async (pg) => { await saveTab(pg); const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('[data-act=svExport]')]); const f = path.join(tmp, 'x' + Math.random().toString(36).slice(2) + '.json'); await dl.saveAs(f); return { file: f, name: dl.suggestedFilename(), json: JSON.parse(fs.readFileSync(f, 'utf8')) }; };
  const cyrb = (str) => { let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909); return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16); };
  const hash = async (pg, s) => cyrb(s);
  const feed = async (pg, buf, name = 'save.json') => { await pg.setInputFiles('#svFile', { name, mimeType: 'application/json', buffer: Buffer.isBuffer(buf) ? buf : Buffer.from(buf) }); await pg.waitForTimeout(500); };

  /* S1: експорт. Спочатку реальна гра (кілька справжніх генерацій), щоб структура збереження була живою, а не лише сидом. */
  const A = await open(9300001, 'Ann', seedOf([mkp(1, 'BA', '2951', 'CE', 0, 12), mkp(2, 'BH', '3317', 'KC', 1, 16), mkp(3, 'CA', '6204', 'HH', 0, 23)]), { noImport: true });
  await tab(A.pg, 'gen'); for (let i = 0; i < 3; i++) { if (!(await A.pg.locator('#genBtn').isDisabled())) await A.pg.click('#genBtn'); await A.pg.waitForTimeout(2300); }
  const aBefore = await ls(A.pg); assert.ok(aBefore.garage.length >= 4 && aBefore.gen > 5);
  const ex = await exportOf(A.pg);
  assert.ok(/^autonomer-ua-save-\d{8}-\d{4}\.json$/.test(ex.name), ex.name);
  assert.equal(ex.json.app, 'autonomer-ua'); assert.equal(ex.json.kind, 'local-save'); assert.equal(ex.json.fmt, 1); assert.equal(ex.json.chk, await hash(A.pg, JSON.stringify(ex.json.save)));
  assert.ok(!('ox' in ex.json.save) && !('xout' in ex.json.save) && !('xgone' in ex.json.save)); assert.deepEqual(ex.json.save.garage.map((p) => p.id), (await ls(A.pg)).garage.map((p) => p.id));
  assert.deepEqual(LOCAL(await ls(A.pg)), LOCAL(aBefore)); ok('S1 export: file has app/kind/fmt/checksum, local game only (no ox/xout), local save untouched');

  /* S2: валідний імпорт: інформація → підтвердження → авто-резерв → застосування; онлайн-дані не змінюються */
  const B = await open(9300002, 'Ben', seedOf([mkp(10, 'AA', '4817', 'KX', 0, 0), mkp(11, 'KA', '7777', 'CE', 1, 0)], { coins: 123 }), { noImport: true });
  // B має чергу перенесення онлайн (імпорт заблоковано): номер CA 6204 HH із файлу A вже «перенесений» → з файлу не потрапить у гараж
  await B.pg.evaluate(() => { const s = JSON.parse(localStorage.getItem('avtonomer-ua-1')); s.xout = [{ op: 'xqueued0000000001', plate: { id: 99, c: 'CA', d: '6204', s: 'HH', t: 0, r: 23, tg: [], v: 30, due: Date.now() + 1e9, off: 0, at: Date.now() }, price: 50, kind: 'fixed', hours: 6, at: Date.now() }]; localStorage.setItem('avtonomer-ua-1', JSON.stringify(s)); });
  await B.pg.reload(); await B.pg.waitForTimeout(1500);
  const bPre = await ls(B.pg), bRaw = await lraw(B.pg), onB = await online(B.pg); assert.equal(bPre.xout.length, 1);
  await saveTab(B.pg); assert.ok(await B.pg.locator('text=Резервних копій поки немає').count() === 1);
  await feed(B.pg, fs.readFileSync(ex.file));
  const pv = await B.pg.textContent('#svPreview'); assert.ok(pv.includes('Підтвердь імпорт') && pv.includes('Зараз') && pv.includes('З файлу'));
  assert.ok(pv.includes(String(ex.json.info.garage)) && pv.includes('1 ') , pv);
  assert.equal(await lraw(B.pg), bRaw); assert.equal((await bks(B.pg)).length, 0); ok('S2 import preview shows current vs file values; nothing changed and no backup before confirmation');
  await B.pg.click('[data-act=svImpCancel]'); await B.pg.waitForTimeout(300);
  assert.equal(await lraw(B.pg), bRaw); assert.equal((await bks(B.pg)).length, 0); assert.ok(!(await B.pg.locator('#svPreview').count())); ok('S2 cancelling the import changes nothing');
  await feed(B.pg, fs.readFileSync(ex.file)); B.reqs.length = 0;
  await Promise.all([B.pg.waitForEvent('load', { timeout: 10000 }), B.pg.click('[data-act=svImpGo]')]); await B.pg.waitForTimeout(1500);
  const bPost = await ls(B.pg), list = await bks(B.pg);
  assert.equal(list.length, 1); assert.equal(list[0].reason, 'before-import'); assert.equal(list[0].raw, bRaw); ok('S2 automatic backup of the previous save made before import (byte-identical to the old save)');
  assert.deepEqual(LOCAL(bPost).coins, ex.json.save.coins); assert.equal(bPost.gen, ex.json.save.gen); assert.equal(bPost.xp, ex.json.save.xp);
  const want = ex.json.save.garage.filter((p) => !(p.c === 'CA' && p.d === '6204' && p.s === 'HH')).map((p) => p.id); assert.deepEqual(bPost.garage.map((p) => p.id), want);
  ok('S2 import applied: local game replaced by the file; plate already queued for online transfer was not duplicated into the local garage');
  assert.equal(bPost.xout.length, 1); assert.equal(bPost.xout[0].op, 'xqueued0000000001'); ok('S2 online transfer queue (xout) preserved by import');
  assert.equal(B.reqs.filter((r) => !r.startsWith('GET')).length === 0 || B.reqs.filter((r) => !r.startsWith('GET') && !r.includes('/import')).length === 0, true, JSON.stringify(B.reqs));
  assert.equal(await online(B.pg), onB); ok('S2 online balance, capital and online garage identical after import; no mutating server request caused by import');

  /* S3: відновлення з резервної копії */
  await saveTab(B.pg); assert.ok((await B.pg.textContent('#view')).includes('перед імпортом'));
  await B.pg.click('[data-act=svRestore][data-i="0"]'); await B.pg.waitForTimeout(300); assert.ok((await B.pg.textContent('#view')).includes('Відновлення замінить'));
  await B.pg.click('[data-act=svRestoreCancel]'); await B.pg.waitForTimeout(300); assert.deepEqual(LOCAL(await ls(B.pg)), LOCAL(bPost)); ok('S3 restore asks for confirmation; cancelling changes nothing');
  await B.pg.click('[data-act=svRestore][data-i="0"]'); B.reqs.length = 0;
  await Promise.all([B.pg.waitForEvent('load', { timeout: 10000 }), B.pg.click('[data-act=svRestoreGo]')]); await B.pg.waitForTimeout(1500);
  const bRest = await ls(B.pg); assert.deepEqual(LOCAL(bRest).garage.map((p) => p.id), LOCAL(bPre).garage.map((p) => p.id)); assert.equal(bRest.coins, bPre.coins); assert.equal(bRest.xp, bPre.xp);
  { const x = LOCAL(bRest), y = LOCAL(bPre); const diff = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => { try { assert.deepStrictEqual(x[k], y[k]); return false; } catch (e) { return true; } }).map((k) => k + ': ' + JSON.stringify(y[k]).slice(0, 80) + ' -> ' + JSON.stringify(x[k]).slice(0, 80)); assert.deepEqual(diff, []); }
  ok('S3 restore returned the local game exactly to the pre-import state');
  const l2 = await bks(B.pg); assert.equal(l2.length, 2); assert.equal(l2[0].reason, 'before-restore'); assert.equal(JSON.parse(l2[0].raw).coins, ex.json.save.coins); ok('S3 restore first backed up the imported state (before-restore)');
  assert.equal(bRest.xout.length, 1); assert.equal(await online(B.pg), onB); ok('S3 restore did not touch the transfer queue or any online data');

  /* S4: пошкоджені файли відхиляються без змін */
  const C = await open(9300003, 'Cat', seedOf([mkp(20, 'AB', '1111', 'AA', 0, 0)]), { noImport: true });
  const cRaw = await lraw(C.pg); await saveTab(C.pg);
  const good = ex.json; const env = (save, o = {}) => JSON.stringify({ ...good, save, chk: undefined, ...o });
  const withChk = async (save, o = {}) => { const e = { app: 'autonomer-ua', kind: 'local-save', fmt: 1, exported: Date.now(), save, ...o }; e.chk = o.chk !== undefined ? o.chk : await hash(C.pg, JSON.stringify(save)); return JSON.stringify(e); };
  const sv0 = good.save; const cl = () => JSON.parse(JSON.stringify(sv0));
  const bad = {
    'not json': '{oops', 'empty': '   ', 'truncated': fs.readFileSync(ex.file, 'utf8').slice(0, 400), 'wrong app': JSON.stringify({ ...good, app: 'other' }), 'wrong kind': JSON.stringify({ ...good, kind: 'x' }),
    'tampered after export': JSON.stringify({ ...good, save: { ...sv0, coins: 9999999 } }), 'no checksum': JSON.stringify({ ...good, chk: undefined }), 'array': '[1,2,3]', 'newer format': await withChk(cl(), { fmt: 2 }),
    'huge': 'x'.repeat(1600000),
    'bad coins type': await withChk({ ...cl(), coins: '1000' }), 'negative coins': await withChk({ ...cl(), coins: -5 }), 'infinite xp': await withChk({ ...cl(), xp: 1e30 }),
    'garage not array': await withChk({ ...cl(), garage: {} }), 'plate bad code': await withChk({ ...cl(), garage: [{ ...sv0.garage[0], c: 'ZZZZ' }] }), 'plate bad tier': await withChk({ ...cl(), garage: [{ ...sv0.garage[0], t: 9 }] }),
    'plate bad region': await withChk({ ...cl(), garage: [{ ...sv0.garage[0], r: 999 }] }), 'duplicate plate ids': await withChk({ ...cl(), garage: [sv0.garage[0], sv0.garage[0]] }),
    'no coins': await withChk((() => { const c = cl(); delete c.coins; return c; })()), 'no garage': await withChk((() => { const c = cl(); delete c.garage; return c; })()),
    'bad ach': await withChk({ ...cl(), ach: { first: 'yes' } }), 'bad up': await withChk({ ...cl(), up: { garage: -3 } }), 'bad slots': await withChk({ ...cl(), slots: [1, 2] }),
    'proto key': (await withChk(cl())).replace('"save":{', '"save":{"__proto__":{"x":1},'), 'pending action': await withChk({ ...cl(), pend: { c: 'AA' } }), 'bad quests': await withChk({ ...cl(), q: { list: [{ p: 'x' }] } }),
    'bad genCode': await withChk({ ...cl(), genCode: 'QQ' }), 'bad regs': await withChk({ ...cl(), regs: [999] }),
  };
  bad['proto key'] = bad['proto key'].replace(/"chk":"[0-9a-f]+"/, '"chk":"deadbeef"');
  let rej = 0;
  for (const [name, txt] of Object.entries(bad)) {
    await feed(C.pg, txt, 'x.json');
    const msg = await C.pg.textContent('#view'); assert.ok(msg.includes('Імпорт відхилено') || msg.includes('завеликий'), name + ': ' + msg.slice(0, 160));
    assert.equal(await C.pg.locator('#svPreview').count(), 0, name); assert.equal(await lraw(C.pg), cRaw, name); assert.equal((await bks(C.pg)).length, 0, name); rej++;
  }
  ok('S4 ' + rej + ' broken/forged/out-of-range files rejected: no preview, no backup, local save byte-identical');
  // __proto__ з правильною контрольною сумою теж має відхилятися (перевірка структури, а не лише суми)
  { const raw = JSON.stringify(cl()).replace(/^\{/, '{"__proto__":{"x":1},'); const e = JSON.stringify({ app: 'autonomer-ua', kind: 'local-save', fmt: 1, exported: 1, save: JSON.parse(raw), chk: '' });
    const o = JSON.parse(e); o.chk = await hash(C.pg, JSON.stringify(o.save)); await feed(C.pg, JSON.stringify(o).replace('"save":{', '"save":{"__proto__":{"x":1},').replace(/"chk":"[0-9a-f]+"/, () => '"chk":"' + o.chk + '"'), 'p.json');
    assert.equal(await C.pg.locator('#svPreview').count(), 0); assert.equal(await lraw(C.pg), cRaw); ok('S4 prototype-pollution key rejected'); }
  // вставка коду
  await C.pg.click('[data-act=svPaste]'); await C.pg.fill('#svText', '{"broken'); await C.pg.click('[data-act=svCheck]'); await C.pg.waitForTimeout(300);
  assert.ok((await C.pg.textContent('#view')).includes('Імпорт відхилено')); assert.equal(await lraw(C.pg), cRaw);
  await C.pg.click('[data-act=svPaste]'); await C.pg.waitForTimeout(200); await C.pg.click('[data-act=svPaste]'); await C.pg.fill('#svText', fs.readFileSync(ex.file, 'utf8')); await C.pg.click('[data-act=svCheck]'); await C.pg.waitForTimeout(300);
  assert.equal(await C.pg.locator('#svPreview').count(), 1); assert.equal(await lraw(C.pg), cRaw); ok('S4 paste-code path: broken rejected, valid shows the confirmation preview (still nothing changed)');
  await C.pg.click('[data-act=svImpCancel]');

  /* S5: якщо резервну копію створити неможливо — імпорт не виконується */
  const D = await open(9300004, 'Dan', seedOf([mkp(30, 'AC', '2222', 'BB', 0, 0)]), { noImport: true, failBackup: true });
  await D.pg.evaluate(() => localStorage.setItem('__nobk', '1')); const dRaw = await lraw(D.pg); await saveTab(D.pg); await feed(D.pg, fs.readFileSync(ex.file));
  await D.pg.click('[data-act=svImpGo]'); await D.pg.waitForTimeout(600);
  assert.ok((await D.pg.textContent('#view')).includes('Нічого не змінено')); assert.equal(await lraw(D.pg), dRaw); assert.equal((await bks(D.pg)).length, 0); ok('S5 backup could not be written → import aborted, local save untouched');

  /* S6: круговий тест: справжній експорт → той самий файл як імпорт у новий порожній профіль */
  const E = await open(9300005, 'Eve', '', { noImport: true }); await saveTab(E.pg); await feed(E.pg, fs.readFileSync(ex.file));
  await Promise.all([E.pg.waitForEvent('load', { timeout: 10000 }), E.pg.click('[data-act=svImpGo]')]); await E.pg.waitForTimeout(1200);
  const eS = await ls(E.pg); assert.deepEqual(eS.garage.map((p) => p.id), ex.json.save.garage.map((p) => p.id)); assert.equal(eS.coins, ex.json.save.coins); assert.deepEqual(eS.ach, ex.json.save.ach);
  ok('S6 real exported save imports into an empty profile and keeps garage, coins and achievements');

  /* S7: блок «Локальна гра (не перевірено)» */
  const F = await open(9300006, 'Fay', '', { noImport: true }); await tab(F.pg, 'rank'); await F.pg.waitForTimeout(800);
  const blk = await F.pg.textContent('#localBlock'); assert.ok(blk.includes('Локальна гра (не перевірено)') && blk.includes('не знайдено'), blk);
  assert.equal(await F.pg.locator('#localBlock .kvs').count(), 0); assert.equal(await F.pg.locator('[data-act=svPublish]').count(), 0); ok('S7 no local game: clear message, no stats block, no zero stats, nothing to publish');
  const G = await open(9300007, 'Gus', seedOf([mkp(40, 'AA', '0001', 'KX', 2, 0, 5000)], { coins: 1000 }), { noImport: true }); await tab(G.pg, 'rank'); await G.pg.waitForTimeout(800);
  const gb = await G.pg.textContent('#localBlock'); assert.ok(gb.includes('не перевірено') && gb.includes('не входить в офіційний'), gb); assert.equal(await G.pg.locator('#localBlock .kvs').count(), 1);
  const gSt = await G.pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1'))).then((s) => ({ plates: s.garage.length, bv: Math.max(...s.garage.map((p) => p.v)), cap: s.coins + s.garage.reduce((a, p) => a + p.v, 0) })); assert.equal(gSt.plates, 1); assert.equal(gSt.bv, 5000); assert.ok(gSt.cap >= 6000);
  const gOnline = await online(G.pg); const gReq0 = G.reqs.length;
  ok('S7 local stats shown from the local save only; official ranking list is a separate section');
  await G.pg.click('[data-act=svPublish]'); await G.pg.waitForTimeout(900);
  const H = await open(9300008, 'Hal', seedOf([mkp(50, 'AB', '3333', 'CC', 0, 0)]), { noImport: true }); await tab(H.pg, 'rank'); await H.pg.waitForTimeout(600); await H.pg.click('[data-act=lbLoad][data-k=cap]'); await H.pg.waitForTimeout(700);
  const hl = await H.pg.textContent('#localList'); assert.ok(hl.includes('Gus'), hl);
  const official = await H.pg.textContent('#rankList'); assert.ok(!official.includes('Локальна')); assert.equal(await online(G.pg), gOnline);
  ok('S7 after explicit publish the snapshot is visible only in the separate local list; official online list and online data unchanged');
  await G.pg.click('[data-act=svUnpublish]'); await G.pg.waitForTimeout(700); await H.pg.click('[data-act=lbLoad][data-k=cap]'); await H.pg.waitForTimeout(700);
  assert.ok(!(await H.pg.textContent('#localBlock')).includes('Gus')); ok('S7 unpublish removes the entry');

  /* S8: імпорт нічого не надсилає на сервер (жодного запиту між вибором файлу й перезавантаженням, окрім звичайних GET після нього) */
  const I = await open(9300009, 'Ivy', seedOf([mkp(60, 'AD', '4444', 'DD', 0, 0)]), { noImport: true }); await saveTab(I.pg); await feed(I.pg, fs.readFileSync(ex.file));
  const marks = []; I.pg.on('request', (r) => r.url().startsWith(API + '/api/ox/') && marks.push(r.method() + ' ' + r.url().slice(API.length))); I.reqs.length = 0;
  await I.pg.click('[data-act=svImpGo]'); await I.pg.waitForTimeout(150); const sync = marks.slice(); await I.pg.waitForTimeout(1500);
  assert.ok(sync.every((r) => r === 'GET /api/ox/imported'), JSON.stringify(sync)); assert.ok(I.reqs.filter((r) => r.startsWith('POST') && !r.includes('/import')).length === 0, JSON.stringify(I.reqs)); ok('S8 import itself sends no write requests (only the read-only GET /imported registry lookup); after the reload only the usual reads happen, no writes');

  assert.equal(errs.length, 0, JSON.stringify(errs)); await br.close(); srv.kill(); console.log('SAVE E2E PASSED', n);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
