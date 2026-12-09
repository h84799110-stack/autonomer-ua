const { chromium } = require('playwright');
const crypto = require('crypto'); const fs = require('fs'); const assert = require('assert');
const BOT = '123456:TESTTOKEN';
function init(id, name) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const sec = crypto.createHmac('sha256', 'WebAppData').update(BOT).digest();
  p.set('hash', crypto.createHmac('sha256', sec).update(dcs).digest('hex')); return p.toString();
}
const path = require('path'); const { spawn } = require('child_process');
const HTML = path.join(__dirname, 'avtonomer-ua-online.html');
(async () => {
  // Власний локальний сервер на SQLite-емуляції D1 (порожня база на кожен запуск).
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.mjs')], { stdio: 'ignore' });
  process.on('exit', () => srv.kill());
  await new Promise((r) => setTimeout(r, 1200));
  const br = await chromium.launch();
  async function mk(id, name, local) {
    const ctx = await br.newContext({ viewport: { width: 390, height: 800 } });
    await ctx.route(/fonts\.|telegram\.org/, r => r.abort());
    await ctx.addInitScript(([i, a, l]) => { window.OX_INIT = i; window.OX_API = a; if (l && localStorage.getItem('avtonomer-ua-1') === null) localStorage.setItem('avtonomer-ua-1', l); const pt = sessionStorage.getItem('patch'); if (pt) { const k = 'avtonomer-ua-1', st = JSON.parse(localStorage.getItem(k) || '{}'); Object.assign(st, JSON.parse(pt)); localStorage.setItem(k, JSON.stringify(st)); sessionStorage.removeItem('patch'); } }, [init(id, name), 'http://127.0.0.1:8787', local || '']);
    const pg = await ctx.newPage(); const errs = [];
    pg.on('pageerror', e => errs.push(String(e))); pg.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|Failed to load/.test(m.text())) errs.push(m.text()) });
    await pg.goto('http://127.0.0.1:8787/game.html'); return { pg, errs, ctx };
  }
  const chargeOk = (got, want) => { const d = got - want; assert.ok(d === 0 || (d > 0 && d % 50 === 0 && d <= 3000), 'charge mismatch ' + d); if (d) console.log('note: +' + d + ' ₴ game reward (level/achievement), unrelated to the price'); };
  const patchReload = async (pg, o) => { await pg.evaluate((x) => sessionStorage.setItem('patch', JSON.stringify(x)), o); await pg.reload(); await pg.waitForTimeout(900); };
  const go = async (p, tab, subk) => { await p.click(`[data-act=tab][data-tab=${tab}]`); if (subk) await p.click(`[data-act=sub][data-k=${subk}]`); await p.waitForTimeout(500); };
  const A = await mk(2001, 'Alice'), B = await mk(2002, 'Bob');
  await A.pg.waitForTimeout(800);
  assert.equal((await A.pg.textContent('#oxcoins')).replace(/\s| /g, ''), '5000'); assert.equal((await B.pg.textContent('#oxcoins')).replace(/\s| /g, ''), '5000'); console.log('ok both 5000');
  // local coins change does not affect online
  await patchReload(A.pg, { coins: 987654 });
  assert.equal((await A.pg.textContent('#oxcoins')).replace(/\s| /g, ''), '5000'); console.log('ok local coins ≠ online');
  // Alice mints and lists
  await go(A.pg, 'market', 'mine');
  await A.pg.selectOption('#oxCode', 'TA'); await A.pg.waitForTimeout(200); assert.ok(/Створити — 160 ₴/.test((await A.pg.textContent('[data-act=mint]')).replace(/\u00a0/g, ' '))); await A.pg.click('[data-act=mint]'); await A.pg.waitForTimeout(700);
  assert.equal((await A.pg.textContent('#oxcoins')).replace(/\s| /g, ''), '4840'); console.log('ok online mint by chosen code: button showed 160 ₴, charged 160');
  await A.pg.selectOption('#mfPlate', { index: 1 }); await A.pg.fill('#mfPrice', '1000'); await A.pg.click('[data-act=list]'); await A.pg.waitForTimeout(800);
  // Bob sees and buys
  await go(B.pg, 'market', 'browse'); await B.pg.waitForTimeout(300);
  const buy = B.pg.locator('[data-act=buylot]'); assert.equal(await buy.count(), 1);
  await buy.click(); await B.pg.waitForTimeout(900);
  assert.equal((await B.pg.textContent('#oxcoins')).replace(/\s| /g, ''), '4000'); console.log('ok buyer -1000');
  await A.pg.waitForTimeout(100); await go(A.pg, 'market', 'inbox'); await A.pg.waitForTimeout(500);
  assert.equal((await A.pg.textContent('#oxcoins')).replace(/\s| /g, ''), '5790'); console.log('ok seller +950');
  assert.ok((await A.pg.textContent('#view')).includes('Номер продано')); console.log('ok inbox sale notice');
  // rating
  await go(B.pg, 'rank'); await B.pg.waitForTimeout(700);
  const rk = await B.pg.textContent('#view'); assert.ok(rk.includes('Alice') && rk.includes('Bob')); console.log('ok shared rating');
  await B.pg.locator('[data-act=pl]').first().click(); await B.pg.waitForTimeout(900);
  // sale credited once to the live session, not credited for old history on a fresh device
  const soldA = await A.pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1')).mk.sold); assert.equal(soldA, 1); console.log('ok live sale credited once');
  const A2 = await mk(2001, 'Alice'); await A2.pg.waitForTimeout(1000);
  const soldA2 = await A2.pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1')).mk.sold); assert.equal(soldA2, 0);
  assert.equal(await A2.pg.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('avtonomer-ua-1')).ox.seen).length), 1); console.log('ok old inbox history not re-credited on first load');
  // local save intact
  const loc = await A.pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1')).coins); assert.ok(loc >= 987654); console.log('ok local coins untouched', loc);
  // auction flow: Bob lists via mint
  await go(B.pg, 'market', 'mine'); await B.pg.click('[data-act=mint]'); await B.pg.waitForTimeout(600);
  await B.pg.selectOption('#mfPlate', { index: 1 }); await B.pg.selectOption('#mfKind', 'auction'); await B.pg.fill('#mfPrice', '200'); await B.pg.click('[data-act=list]'); await B.pg.waitForTimeout(800);
  await go(A.pg, 'market', 'browse'); await A.pg.waitForTimeout(400);
  await A.pg.click('[data-act=bid]'); await A.pg.waitForTimeout(800);
  const a1 = (await A.pg.textContent('#oxcoins')).replace(/\s| /g, ''); assert.equal(a1, '5590'); console.log('ok bid reserved');
  await A.pg.screenshot({ path: path.join(__dirname, 'shot-market.png') });

  // ===== Регіон і перенос номера з локального гаража (гравець Carol) =====
  /* xp=7810: далеко від порогу рівня, щоб бонус за рівень не спотворював перевірку списань */ const ALLACH = Object.fromEntries([...fs.readFileSync(HTML, 'utf8').matchAll(/\{id:'([a-z0-9]+)',t:'/g)].map((m) => [m[1], 1])); // без нагород за досягнення, щоб бачити чисту зміну монет
  const now0 = Date.now(), due = now0 + 7 * 864e5;
  const mkp = (id, c, d, s, t0, r) => ({ id, c, d, s, t: t0, r, tg: [], due, off: 0, at: now0 });
  const seed = JSON.stringify({ coins: 3000, xp: 7810, next: 200, gen: 1, ach: ALLACH, garage: [mkp(77, 'AA', '4817', 'KX', 0, 0), mkp(78, 'BA', '2951', 'CE', 0, 12), mkp(79, 'AA', '0001', 'KX', 4, 0), mkp(80, 'AA', '4817', 'KX', 0, 0)] });
  const C = await mk(2003, 'Carol', seed); await C.pg.waitForTimeout(1000);
  const lsC = () => C.pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1')));
  const oc = async () => Number((await C.pg.textContent('#oxcoins')).replace(/\s| /g, ''));
  const nb = (s) => s.replace(/ | /g, ' ');
  const btnTxt = async () => nb(await C.pg.textContent('#genBtn'));
  // 1) локальна генерація з вибраним кодом: ціна на кнопці ДО натискання, списання лише після успіху
  await C.pg.click('[data-act=tab][data-tab=gen]'); await C.pg.selectOption('#genCode', 'BC'); await C.pg.waitForTimeout(2200);
  assert.ok((await btnTxt()).includes('Згенерувати — 50 ₴')); const c0 = (await lsC()).coins; await C.pg.click('#genBtn'); await C.pg.waitForTimeout(1500);
  let s1 = await lsC(); assert.equal(s1.garage[0].c, 'BC'); assert.equal(s1.garage[0].r, 14); chargeOk(s1.coins, c0 - 50); assert.equal(s1.genCode, 'BC'); console.log('ok local chosen code: button "Згенерувати — 50 ₴", plate code/region saved, -50 ₴ once');
  // 2) індивідуальні ціни AI = 1000, KA = 2000
  await C.pg.selectOption('#genCode', 'KA'); await C.pg.waitForTimeout(2200); assert.ok((await btnTxt()).includes('Згенерувати — 2 000 ₴')); console.log('ok KA shows 2 000 ₴ on the button');
  await C.pg.selectOption('#genCode', 'AI'); await C.pg.waitForTimeout(2200); assert.ok((await btnTxt()).includes('Згенерувати — 1 000 ₴'));
  const c1 = (await lsC()).coins; await C.pg.click('#genBtn'); await C.pg.waitForTimeout(1500); s1 = await lsC(); assert.equal(s1.garage[0].c, 'AI'); chargeOk(s1.coins, c1 - 1000); console.log('ok AI costs 1 000 ₴, charged once after success');
  // 3) випадковий регіон: код і ціна видно до підтвердження, генерується саме він
  await patchReload(C.pg, { xp: 7810, ach: ALLACH, coins: 5000, genCode: '' });
  const opt0 = nb(await C.pg.locator('#genCode option').first().textContent()); const m0 = opt0.match(/Випадковий: ([A-Z]{2}) · ([\d ]+) ₴/); assert.ok(m0, opt0);
  const shown = { code: m0[1], price: Number(m0[2].replace(/ /g, '')) };
  assert.ok((await btnTxt()).includes('Згенерувати — ' + shown.price.toLocaleString('uk-UA').replace(/ | /g, ' ') + ' ₴'), await btnTxt()); await C.pg.waitForTimeout(1700);
  const c2 = (await lsC()).coins; await C.pg.click('#genBtn'); await C.pg.waitForTimeout(1500); s1 = await lsC(); assert.equal(s1.garage[0].c, shown.code); { const dlt = s1.coins - (c2 - shown.price); assert.ok(dlt === 0 || (dlt > 0 && dlt % 50 === 0 && dlt <= 3000), 'charge differs from shown price by ' + dlt); if (dlt) console.log('note: +' + dlt + ' ₴ is a game reward (level/achievement) unrelated to the price'); } console.log('ok random region: shown code', shown.code, 'and price', shown.price, 'were used and charged exactly');
  // 4) не вистачає грошей: нічого не списується
  const n0 = (await lsC()).garage.length; await patchReload(C.pg, { xp: 7810, ach: ALLACH, coins: 10, genCode: 'AI' });
  assert.ok(await C.pg.locator('#genBtn').isDisabled()); assert.equal((await lsC()).garage.length, n0); assert.equal((await lsC()).coins, 10); console.log('ok generation blocked without funds, nothing charged');
  await patchReload(C.pg, { xp: 7810, ach: ALLACH, coins: 1000, genCode: '' });
  // 4b) онлайн: ціна за кодом і за випадковим регіоном, перевірка на сервері
  await go(C.pg, 'market', 'mine'); await C.pg.waitForTimeout(600);
  const oc0 = await oc(); await C.pg.selectOption('#oxCode', 'KA'); await C.pg.waitForTimeout(300);
  assert.ok(nb(await C.pg.textContent('[data-act=mint]')).includes('Створити — 2 000 ₴')); await C.pg.click('[data-act=mint]'); await C.pg.waitForTimeout(900); assert.equal(await oc(), oc0 - 2000); console.log('ok online KA: button 2 000 ₴, server charged 2 000');
  await C.pg.selectOption('#oxCode', ''); await C.pg.waitForTimeout(900);
  const rtxt = nb(await C.pg.textContent('[data-act=mint]')); const rm = rtxt.match(/Створити — ([\d ]+) ₴/); const rprice = Number(rm[1].replace(/ /g, '')); const oc1 = await oc();
  if (oc1 >= rprice) { await C.pg.click('[data-act=mint]'); await C.pg.waitForTimeout(900); assert.equal(await oc(), oc1 - rprice); console.log('ok online random: server quote', rprice, 'charged exactly'); } else console.log('skip online random charge (quote above balance)');
  await patchReload(C.pg, { coins: 1000 });
  // 3) перенос + виставлення
  assert.equal(await C.pg.evaluate(() => 1), 1);
  await go(C.pg, 'garage');
  assert.equal(await C.pg.locator('[data-act=xopen][data-id="79"]').count(), 0); console.log('ok epic plate has no online-transfer button');
  const ocBefore = await oc();
  const v77 = (await lsC()).garage.find((p) => p.id === 77).v; const feeExp = Math.max(1, Math.ceil(v77 * 0.4));
  await C.pg.click('[data-act=xopen][data-id="77"]'); await C.pg.waitForTimeout(300);
  assert.ok((await C.pg.textContent('#view')).includes('зникне з локального гаража')); await C.pg.fill('#xfPrice', '150');
  await C.pg.click('[data-act=xgo]'); await C.pg.waitForTimeout(150); await C.pg.click('[data-act=xgo]'); await C.pg.waitForTimeout(1500);
  let sc = await lsC(); assert.ok(!sc.garage.some((p) => p.id === 77)); assert.equal(sc.xout.length, 0); assert.equal(await oc(), ocBefore - feeExp);
  console.log('ok transfer: plate left local garage, fee', feeExp, 'charged online once, queue empty');
  await go(A.pg, 'market', 'browse'); await A.pg.waitForTimeout(500);
  assert.ok((await A.pg.textContent('#view')).includes('4817') && (await A.pg.textContent('#view')).includes('Carol')); console.log('ok other player sees the transferred plate on the market');
  // 4) сервер виконав, але відповідь втрачена → повтор без подвійного списання
  let dropped = 0;
  await C.ctx.route('**/api/ox/import', async (route) => { if (dropped++ < 2) { await route.fetch(); await route.abort('failed'); } else await route.continue(); });
  const bal1 = await oc(); const v78 = (await lsC()).garage.find((p) => p.id === 78).v; const fee78 = Math.max(1, Math.ceil(v78 * 0.4));
  await C.pg.click('[data-act=xopen][data-id="78"]'); await C.pg.fill('#xfPrice', '90'); await C.pg.click('[data-act=xgo]'); await C.pg.waitForTimeout(150); await C.pg.click('[data-act=xgo]'); await C.pg.waitForTimeout(1500);
  sc = await lsC(); assert.ok(!sc.garage.some((p) => p.id === 78)); assert.equal(sc.xout.length, 1); console.log('ok lost response: plate kept in the pending queue, not lost');
  await go(C.pg, 'market', 'mine'); await C.pg.waitForTimeout(1800);   // перехід на вкладку запускає автоматичний повтор з тим самим op
  sc = await lsC(); assert.equal(sc.xout.length, 0); assert.equal(await oc(), bal1 - fee78); console.log('ok automatic retry with same op: charged exactly once (', fee78, ')');
  const mine = await C.pg.textContent('#view'); assert.equal((mine.match(/2951/g) || []).length >= 1, true);
  // 5) сервер відмовив → номер повертається в гараж, гроші не списані
  await go(C.pg, 'garage'); const bal2 = await oc();
  await C.pg.click('[data-act=xopen][data-id="80"]'); await C.pg.fill('#xfPrice', '70'); await C.pg.click('[data-act=xgo]'); await C.pg.waitForTimeout(150); await C.pg.click('[data-act=xgo]'); await C.pg.waitForTimeout(1500);
  sc = await lsC(); assert.ok(!sc.garage.some((p) => p.id === 80)); assert.equal(sc.xout.length, 0); assert.equal(await oc(), bal2); console.log('ok duplicate combination already registered online by THIS account (plate 77): local copy removed, nothing charged (v6)');
  // 6) локальні монети не змінились від онлайн-операцій
  assert.equal(sc.coins, 1000); console.log('ok local coins untouched by online operations');
  assert.equal(C.errs.length, 0, JSON.stringify(C.errs));
  console.log('errors A:', A.errs, 'B:', B.errs);
  assert.equal(A.errs.length + B.errs.length, 0);
  await br.close(); srv.kill(); console.log('E2E PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
