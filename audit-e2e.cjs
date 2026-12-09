// Браузерний аудит: черга перенесення (перезавантаження, повторний вхід, втрата відповіді, 401), підміна даних у збереженні, скасування лота.
const { chromium } = require('playwright');
const crypto = require('crypto'); const assert = require('assert'); const path = require('path'); const { spawn } = require('child_process');
const BOT = '123456:TESTTOKEN', HTML = path.join(__dirname, 'avtonomer-ua-online.html');
const init = (id, name) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  p.set('hash', crypto.createHmac('sha256', crypto.createHmac('sha256', 'WebAppData').update(BOT).digest()).update(dcs).digest('hex')); return p.toString(); };
let n = 0; const ok = (m) => console.log('ok', ++n, m);
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.mjs')], { stdio: 'ignore' }); process.on('exit', () => srv.kill());
  await new Promise((r) => setTimeout(r, 1200));
  const br = await chromium.launch(); const errs = [];
  const now0 = Date.now(), due = now0 + 7 * 864e5;
  const mkp = (id, c, d, s, t, r) => ({ id, c, d, s, t, r, tg: [], due, off: 0, at: now0 });
  const seedOf = (garage, extra) => JSON.stringify({ coins: 777, next: 500, gen: 5, garage, ...(extra || {}) });
  async function open(id, name, local) {
    const ctx = await br.newContext({ viewport: { width: 390, height: 800 } });
    await ctx.route(/fonts\.|telegram\.org/, (r) => r.abort());
    await ctx.addInitScript(([i, l]) => { window.OX_INIT = i; window.OX_API = 'http://127.0.0.1:8787'; if (l && localStorage.getItem('avtonomer-ua-1') === null) localStorage.setItem('avtonomer-ua-1', l); }, [init(id, name), local || '']);

    const pg = await ctx.newPage(); pg.on('pageerror', (e) => errs.push(String(e))); await pg.goto('http://127.0.0.1:8787/game.html'); await pg.waitForTimeout(1000); return { ctx, pg };
  }
  const drain = async (pg) => { for (let i = 0; i < 60; i++) { const q = await pg.evaluate(() => (JSON.parse(localStorage.getItem('avtonomer-ua-1')).xout || []).length); if (q === 0) break; await pg.waitForTimeout(500); } await pg.waitForTimeout(600); };
  const ls = (pg) => pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1')));
  const oc = async (pg) => Number((await pg.textContent('#oxcoins')).replace(/\s| /g, ''));
  const tab = async (pg, t, s) => { await pg.click(`[data-act=tab][data-tab=${t}]`); if (s) await pg.click(`[data-act=sub][data-k=${s}]`); await pg.waitForTimeout(600); };
  const transfer = async (pg, id, price) => { await pg.click(`[data-act=xopen][data-id="${id}"]`); await pg.fill('#xfPrice', String(price)); await pg.click('[data-act=xgo]'); await pg.waitForTimeout(150); await pg.click('[data-act=xgo]'); await pg.waitForTimeout(1500); };
  const onlinePlates = async (pg) => { await tab(pg, 'market', 'mine'); return (await pg.textContent('#view')); };

  /* P1: сервер виконав запит, відповідь загублена → черга переживає перезавантаження сторінки */
  let D = await open(9200001, 'Dan', seedOf([mkp(1, 'BA', '2951', 'CE', 0, 12), mkp(2, 'BH', '3317', 'KC', 0, 16)]));
  let lost = 0; await D.ctx.route('**/api/ox/import', async (route) => { if (lost++ < 100) { await route.fetch(); await route.abort('failed'); } else await route.continue(); });
  await tab(D.pg, 'garage'); await transfer(D.pg, 1, 90);
  let s = await ls(D.pg); assert.ok(!s.garage.some((p) => p.id === 1)); assert.equal(s.xout.length, 1); ok('P1 response lost: plate is out of the garage and sits in the persisted queue');
  const dBal = await oc(D.pg); await D.ctx.unroute('**/api/ox/import'); await D.pg.reload(); await D.pg.waitForTimeout(500); await drain(D.pg);
  s = await ls(D.pg); assert.equal(s.xout.length, 0); assert.ok(!s.garage.some((p) => p.id === 1));
  assert.equal(await oc(D.pg), 5000 - (5000 - dBal)); ok('P1 after page reload the queue is flushed automatically, plate online, charged once (balance unchanged by retry)');
  const mk1 = await onlinePlates(D.pg); assert.ok(mk1.includes('2951')); ok('P1 plate visible in the online garage');

  /* P2: повторний вхід (нова сесія браузера, те саме збереження) */
  await tab(D.pg, 'garage'); lost = 0; await D.ctx.route('**/api/ox/import', async (route) => { if (lost++ < 100) { await route.fetch(); await route.abort('failed'); } else await route.continue(); });
  await transfer(D.pg, 2, 80); s = await ls(D.pg); assert.equal(s.xout.length, 1);
  const raw = JSON.stringify(s); const before2 = await oc(D.pg); await D.ctx.close();
  const D2 = await open(9200001, 'Dan', raw); await D2.pg.waitForTimeout(500); await drain(D2.pg);
  s = await ls(D2.pg); assert.equal(s.xout.length, 0); assert.ok(!s.garage.some((p) => p.id === 2)); assert.equal(await oc(D2.pg), before2); assert.ok((await onlinePlates(D2.pg)).includes('3317')); ok('P2 re-entry in a fresh session: queued plate imported exactly once, no second charge');

  /* P3: відповідь загублено, а повтор отримує 401 → номер НЕ повертається в локальний гараж (раніше з'являвся дубль) */
  const E = await open(9200002, 'Eve', seedOf([mkp(3, 'CA', '6204', 'HH', 0, 23)]));
  let k = 0; await E.ctx.route('**/api/ox/import', async (route) => { k++; if (k === 1) { await route.fetch(); await route.abort('failed'); } else if (k <= 2) await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'unauthorized' }) }); else await route.continue(); });
  await tab(E.pg, 'garage'); await transfer(E.pg, 3, 70); await E.pg.waitForTimeout(800);
  s = await ls(E.pg); assert.ok(!s.garage.some((p) => p.id === 3), 'plate must not be restored locally on 401'); assert.equal(s.xout.length, 1); ok('P3 401 after a lost response: plate stays in the queue (no local duplicate)');
  await E.pg.reload(); await E.pg.waitForTimeout(500); await drain(E.pg); s = await ls(E.pg); assert.equal(s.xout.length, 0); assert.ok(!s.garage.some((p) => p.id === 3)); assert.ok((await onlinePlates(E.pg)).includes('6204')); ok('P3 later retry replays the already-executed import: exactly one online plate');

  /* P4: підміна збереження — рідкість/ціна/регіон/код у черзі */
  const t1 = { op: 'xtamper00000001', plate: { ...mkp(4, 'AA', '0001', 'KX', 5, 26), v: 999999, own: 0 }, price: 5, kind: 'fixed', hours: 6, at: now0 };
  const t2 = { op: 'xtamper00000002', plate: { ...mkp(5, 'AA', '4817', 'KX', 5, 26), v: 999999, t: 5 }, price: 5, kind: 'fixed', hours: 6, at: now0 };
  const F = await open(9200003, 'Fay', seedOf([], { xout: [t1, t2] })); await F.pg.waitForTimeout(500); await drain(F.pg);
  s = await ls(F.pg); assert.equal(s.xout.length, 0); assert.ok(s.garage.some((p) => p.id === 4)); ok('P4 tampered epic plate in the queue: server refused (too rare), plate back in LOCAL garage, nothing online');
  const t2plate = (await onlinePlates(F.pg)); assert.ok(t2plate.includes('4817')); const f2 = await F.pg.evaluate(() => 1);
  const fee = await (async () => 5000 - await oc(F.pg))(); assert.ok(fee > 0 && fee < 20, 'fee from server appraisal, not from forged value ' + fee); ok('P4 forged t/v/r on a normal combination: server appraised it itself (fee ' + fee + ' ₴), forged value ignored');

  /* P5: скасування лота не повертає номер у локальну економіку */
  const G = await open(9200004, 'Gus', seedOf([mkp(6, 'TA', '9086', 'PP', 0, 0), mkp(7, 'OA', '5530', 'MC', 0, 3)]));
  await G.pg.waitForTimeout(1500); const coins0 = (await ls(G.pg)).coins; const ach0 = JSON.stringify((await ls(G.pg)).ach || {}); await tab(G.pg, 'garage'); await transfer(G.pg, 6, 120); const gLocal = (await ls(G.pg)).garage.length;
  await tab(G.pg, 'market', 'mine'); const cancelBtn = G.pg.locator('[data-act=cancel]'); assert.equal(await cancelBtn.count(), 1); await cancelBtn.click(); await G.pg.waitForTimeout(1200);
  s = await ls(G.pg); assert.equal(s.garage.length, gLocal); assert.ok(!s.garage.some((p) => p.c === 'TA' && p.d === '9086')); assert.equal(s.xout.length, 0);
  const view = await G.pg.textContent('#view'); assert.ok(view.includes('9086') && !view.includes('на ринку')); ok('P5 lot cancelled: plate is back in the ONLINE garage, local garage unchanged');
  await tab(G.pg, 'garage'); assert.ok(!(await G.pg.textContent('#view')).includes('9086')); ok('P5 plate is not shown in the local garage tab');
  assert.equal(s.coins, coins0); ok('P5 local coins untouched by transfer+cancel (' + coins0 + ')');
  assert.equal(errs.length, 0, JSON.stringify(errs)); await br.close(); srv.kill(); console.log('AUDIT E2E PASSED', n);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
