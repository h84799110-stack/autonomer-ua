// v6: перенесення між пристроями, реєстр переносів, експорт резервних копій, крайні випадки файлів. Локальний сервер = Worker на SQLite-емуляції D1.
const { chromium } = require('playwright');
const crypto = require('crypto'); const assert = require('assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { spawn } = require('child_process');
const BOT = '123456:TESTTOKEN', URL = 'http://127.0.0.1:8787/game.html', API = 'http://127.0.0.1:8787';
const init = (id, name) => { const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: name }) });
  const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  p.set('hash', crypto.createHmac('sha256', crypto.createHmac('sha256', 'WebAppData').update(BOT).digest()).update(dcs).digest('hex')); return p.toString(); };
const cyrb = (str) => { let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909); return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16); };
let n = 0; const ok = (m) => console.log('ok', ++n, m);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xd-'));
(async () => {
  const srv = spawn(process.execPath, [path.join(__dirname, 'server.mjs')], { stdio: 'ignore' }); process.on('exit', () => srv.kill());
  await new Promise((r) => setTimeout(r, 1200));
  const br = await chromium.launch(); const errs = [];
  const now0 = Date.now(), due = now0 + 7 * 864e5;
  const HTMLTXT = fs.readFileSync(path.join(__dirname, 'avtonomer-ua-online.html'), 'utf8');
  const ALLACH = Object.fromEntries([...HTMLTXT.matchAll(/\{id:'([a-z0-9]+)',t:'/g)].map((m) => [m[1], 1]));
  const mkp = (id, c, d, s, t, r, v) => ({ id, c, d, s, t, r, tg: [], v: v || 20 + id, due, off: 0, at: now0 });
  const seedOf = (garage, extra) => JSON.stringify({ coins: 777, next: 500, gen: 5, xp: 7810, ach: ALLACH, garage, ...(extra || {}) });
  async function open(id, name, local, opts = {}) {
    const ctx = await br.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true });
    await ctx.route(/fonts\.|telegram\.org/, (r) => r.abort());
    await ctx.addInitScript(([i, l]) => { window.OX_INIT = i; window.OX_API = 'http://127.0.0.1:8787'; window.__clip = ''; try { navigator.clipboard.writeText = async (t) => { window.__clip = t; }; } catch (e) {}
      if (l && localStorage.getItem('avtonomer-ua-1') === null) localStorage.setItem('avtonomer-ua-1', l); }, [id ? init(id, name) : '', local || '']);
    const pg = await ctx.newPage(); pg.on('pageerror', (e) => errs.push(String(e)));
    await pg.goto(URL); await pg.waitForTimeout(1200); return { ctx, pg };
  }
  const ls = (pg) => pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-1')));
  const lraw = (pg) => pg.evaluate(() => localStorage.getItem('avtonomer-ua-1'));
  const bks = (pg) => pg.evaluate(() => JSON.parse(localStorage.getItem('avtonomer-ua-backups') || '[]'));
  const LOCAL = (s) => { const c = JSON.parse(JSON.stringify(s)); for (const k of ['ox', 'xout', 'xgone', 'fat', 'bank']) delete c[k]; return c; };
  const tab = async (pg, t) => { await pg.click(`[data-act=tab][data-tab=${t}]`); await pg.waitForTimeout(500); };
  const saveTab = async (pg) => { await tab(pg, 'garage'); await pg.click('[data-act=sub][data-k=save]'); await pg.waitForTimeout(400); };
  const oc = async (pg) => Number((await pg.textContent('#oxcoins')).replace(/\s| /g, ''));
  const api = (pg, p) => pg.evaluate(async ([a, p]) => (await (await fetch(a + '/api/ox/' + p, { headers: { Authorization: 'tma ' + window.OX_INIT } })).json()), [API, p]);
  const transfer = async (pg, id, price) => { await tab(pg, 'garage'); await pg.click('[data-act=sub][data-k=list]'); await pg.waitForTimeout(300); await pg.click(`[data-act=xopen][data-id="${id}"]`); await pg.fill('#xfPrice', String(price)); await pg.click('[data-act=xgo]'); await pg.waitForTimeout(150); await pg.click('[data-act=xgo]'); await pg.waitForTimeout(2500); };
  const exportOf = async (pg) => { await saveTab(pg); const [dl] = await Promise.all([pg.waitForEvent('download'), pg.click('[data-act=svExport]')]); const f = path.join(tmp, 'x' + Math.random().toString(36).slice(2) + '.json'); await dl.saveAs(f); return { file: f, json: JSON.parse(fs.readFileSync(f, 'utf8')) }; };
  const feed = async (pg, buf, name = 'save.json') => { await pg.setInputFiles('#svFile', { name, mimeType: 'application/json', buffer: Buffer.isBuffer(buf) ? buf : Buffer.from(buf) }); await pg.waitForTimeout(900); };
  const env = (save, o = {}) => JSON.stringify({ app: 'autonomer-ua', kind: 'local-save', fmt: 1, exported: Date.now(), save, chk: cyrb(JSON.stringify(save)), ...o });
  const U = 9400001;

  /* X1–X2: експорт → перенос онлайн → імпорт старого файлу на ІНШОМУ пристрої (той самий акаунт) */
  const D1 = await open(U, 'Uma', seedOf([mkp(1, 'BA', '2951', 'CE', 0, 12), mkp(2, 'BH', '3317', 'KC', 0, 16), mkp(3, 'CA', '6204', 'HH', 0, 23)]));
  const F = await exportOf(D1.pg); assert.equal(F.json.save.garage.length, 3);
  await transfer(D1.pg, 1, 5);
  assert.ok(!(await ls(D1.pg)).garage.some((p) => p.id === 1)); const on1 = await api(D1.pg, 'plates'); assert.equal(on1.plates.length, 1); const bal1 = (await api(D1.pg, 'me')).me.balance;
  const D2 = await open(U, 'Uma', '');   // інший пристрій: порожнє сховище, той самий Telegram-акаунт
  await saveTab(D2.pg); await feed(D2.pg, fs.readFileSync(F.file));
  const pv = await D2.pg.textContent('#svPreview'); assert.ok(pv.includes('вже перенесено онлайн') && pv.includes('Звірено з онлайн-реєстром'), pv);
  await Promise.all([D2.pg.waitForEvent('load', { timeout: 10000 }), D2.pg.click('[data-act=svImpGo]')]); await D2.pg.waitForTimeout(1500);
  const s2 = await ls(D2.pg); assert.deepEqual(s2.garage.map((p) => p.c + p.d + p.s).sort(), ['BH3317KC', 'CA6204HH']); assert.ok(s2.xgone.includes('BA2951CE'));
  const on2 = await api(D2.pg, 'plates'); assert.equal(on2.plates.length, 1); assert.equal((await api(D2.pg, 'me')).me.balance, bal1);
  ok('X1/X2 file exported BEFORE the online transfer, imported on another device of the same account: the transferred plate did NOT return to the local garage; online garage and balance unchanged');
  // номер продано іншому гравцю — реєстр усе одно знає про перенос
  await tab(D1.pg, 'market'); await D1.pg.click('[data-act=sub][data-k=mine]'); await D1.pg.waitForTimeout(600);
  const lst = await api(D1.pg, 'listings'); const lid = lst.listings.find((l) => l.mine).id;
  const V = await open(9400002, 'Vic', ''); const buy = await V.pg.evaluate(async ([a, id]) => (await (await fetch(a + '/api/ox/buy', { method: 'POST', headers: { Authorization: 'tma ' + window.OX_INIT, 'Content-Type': 'application/json' }, body: JSON.stringify({ listing_id: id }) })).json()), [API, lid]); assert.equal(buy.ok, true);
  assert.equal((await api(D1.pg, 'plates')).plates.length, 0);
  const D3 = await open(U, 'Uma', ''); await saveTab(D3.pg); await feed(D3.pg, fs.readFileSync(F.file));
  assert.ok((await D3.pg.textContent('#svPreview')).includes('вже перенесено онлайн'));
  await Promise.all([D3.pg.waitForEvent('load', { timeout: 10000 }), D3.pg.click('[data-act=svImpGo]')]); await D3.pg.waitForTimeout(1500);
  assert.ok(!(await ls(D3.pg)).garage.some((p) => p.c + p.d + p.s === 'BA2951CE')); ok('X2 even after the plate was SOLD to another player the old file cannot bring it back (registry keeps transfer history)');
  // інший акаунт не має цієї історії: його локальна гра — окрема економіка
  const W = await open(9400003, 'Wen', ''); await saveTab(W.pg); await feed(W.pg, fs.readFileSync(F.file));
  assert.ok(!(await W.pg.textContent('#svPreview')).includes('вже перенесено онлайн')); ok('X2 a DIFFERENT account importing the same file keeps its own local copy (separate local economy; documented)');

  /* X3: звірка неможлива → імпорт блокується; поза Telegram — дозволено з попередженням */
  const D4 = await open(U, 'Uma', seedOf([mkp(9, 'AA', '0009', 'KX', 0, 0)])); await D4.ctx.route('**/api/ox/imported', (r) => r.abort('failed'));
  const raw4 = JSON.stringify(LOCAL(await ls(D4.pg))); await saveTab(D4.pg); await feed(D4.pg, fs.readFileSync(F.file));
  assert.ok((await D4.pg.textContent('#svPreview')).includes('Не вдалося звірити')); assert.equal(await D4.pg.locator('[data-act=svImpGo]').isDisabled(), true); assert.equal(JSON.stringify(LOCAL(await ls(D4.pg))), raw4); assert.equal((await bks(D4.pg)).length, 0);
  ok('X3 registry unreachable: import button disabled, nothing changed, no backup');
  await D4.ctx.unroute('**/api/ox/imported'); await feed(D4.pg, fs.readFileSync(F.file)); assert.equal(await D4.pg.locator('[data-act=svImpGo]').isDisabled(), false);
  await D4.ctx.route('**/api/ox/imported', (r) => r.abort('failed')); await D4.pg.click('[data-act=svImpGo]'); await D4.pg.waitForTimeout(800);
  assert.ok((await D4.pg.textContent('#view')).includes('Не вдалося звірити')); assert.equal(JSON.stringify(LOCAL(await ls(D4.pg))), raw4); assert.equal((await bks(D4.pg)).length, 0); ok('X3 registry lost between preview and confirmation: import aborted, nothing changed, no backup');
  const N = await open(0, '', ''); await saveTab(N.pg); await feed(N.pg, fs.readFileSync(F.file));
  const pvN = await N.pg.textContent('#svPreview'); assert.ok(pvN.includes('не підключено') && !(await N.pg.locator('[data-act=svImpGo]').isDisabled())); ok('X3 outside Telegram (no account) import is allowed with an explicit "registry not checked" warning');

  /* X4: той самий номер лишився локально на другому пристрої і його переносять повторно → локальну копію прибрано, дубля онлайн немає */
  const X = 9400010; const seedX = seedOf([mkp(1, 'BA', '5129', 'CE', 0, 12), mkp(2, 'BH', '6342', 'KC', 0, 16)]);
  const A = await open(X, 'Xan', seedX), B = await open(X, 'Xan', seedX);
  await transfer(A.pg, 1, 5); assert.equal((await api(A.pg, 'plates')).plates.length, 1); const balA = (await api(A.pg, 'me')).me.balance;
  await transfer(B.pg, 1, 5); await B.pg.waitForTimeout(1500);
  const sB = await ls(B.pg); assert.ok(!sB.garage.some((p) => p.c + p.d + p.s === 'BA5129CE')); assert.equal(sB.xout.length, 0);
  assert.equal((await api(B.pg, 'plates')).plates.length, 1); assert.equal((await api(B.pg, 'me')).me.balance, balA); ok('X4 same plate transferred from a second device: server refuses (code is unique online), local copy removed instead of restored, one online plate, one fee');

  // X4b: той самий код уже онлайн у ДРУГОГО акаунта → локальний номер повертається в гараж (це не наш перенос), нічого не списано
  const P1 = await open(9400011, 'Pia', seedOf([mkp(1, 'BA', '8123', 'CE', 0, 12)])), P2 = await open(9400012, 'Pol', seedOf([mkp(1, 'BA', '8123', 'CE', 0, 12)]));
  await transfer(P1.pg, 1, 5); assert.equal((await api(P1.pg, 'plates')).plates.length, 1); const balP2 = (await api(P2.pg, 'me')).me.balance;
  await transfer(P2.pg, 1, 5); await P2.pg.waitForTimeout(1200);
  const sP2 = await ls(P2.pg); assert.ok(sP2.garage.some((p) => p.c + p.d + p.s === 'BA8123CE')); assert.equal(sP2.xout.length, 0); assert.equal((await api(P2.pg, 'me')).me.balance, balP2); assert.equal((await api(P2.pg, 'plates')).plates.length, 0);
  ok('X4b code already online under ANOTHER account: local plate stays in the local garage, nothing charged');

  /* X5 (пункт 3): експорт резервної копії файлом і кодом → відновлення після очищення даних браузера */
  const R = await open(9400020, 'Rex', seedOf([mkp(1, 'AD', '1111', 'FF', 0, 0), mkp(2, 'AE', '2222', 'GG', 0, 0)]), {});
  const E1 = await exportOf(R.pg); const pre = LOCAL(await ls(R.pg));
  const other = seedOf([mkp(7, 'AH', '7777', 'HH', 0, 0)], { coins: 55 });
  await saveTab(R.pg); await feed(R.pg, env(JSON.parse(other))); await Promise.all([R.pg.waitForEvent('load', { timeout: 10000 }), R.pg.click('[data-act=svImpGo]')]); await R.pg.waitForTimeout(1500);
  assert.equal((await bks(R.pg)).length, 1); await saveTab(R.pg);
  const [dl] = await Promise.all([R.pg.waitForEvent('download'), R.pg.click('[data-act=svBkExport][data-i="0"]')]); const bf = path.join(tmp, 'backup.json'); await dl.saveAs(bf);
  assert.ok(/^autonomer-ua-backup-\d{8}-\d{4}\.json$/.test(dl.suggestedFilename()), dl.suggestedFilename());
  await R.pg.click('[data-act=svBkCopy][data-i="0"]'); await R.pg.waitForTimeout(300); const code = await R.pg.evaluate(() => window.__clip); assert.ok(code.length > 100);
  assert.equal(JSON.parse(code).chk, JSON.parse(fs.readFileSync(bf, 'utf8')).chk);
  // «очищення даних браузера»: новий контекст без сховища; відновлення з файлу
  const R2 = await open(9400020, 'Rex', ''); await saveTab(R2.pg); assert.equal((await bks(R2.pg)).length, 0);
  await feed(R2.pg, fs.readFileSync(bf)); await Promise.all([R2.pg.waitForEvent('load', { timeout: 10000 }), R2.pg.click('[data-act=svImpGo]')]); await R2.pg.waitForTimeout(1500);
  const rs = LOCAL(await ls(R2.pg)); assert.deepEqual(rs.garage.map((p) => p.c + p.d + p.s).sort(), pre.garage.map((p) => p.c + p.d + p.s).sort()); assert.equal(rs.coins, pre.coins);
  ok('X5 backup exported as a FILE, browser data wiped (fresh storage), backup file imported: local game restored exactly');
  const R3 = await open(9400020, 'Rex', ''); await saveTab(R3.pg); await R3.pg.click('[data-act=svPaste]'); await R3.pg.fill('#svText', code); await R3.pg.click('[data-act=svCheck]'); await R3.pg.waitForTimeout(800);
  assert.ok(await R3.pg.locator('#svPreview').count()); await Promise.all([R3.pg.waitForEvent('load', { timeout: 10000 }), R3.pg.click('[data-act=svImpGo]')]); await R3.pg.waitForTimeout(1500);
  assert.equal((await ls(R3.pg)).coins, pre.coins); ok('X5 backup exported as a CODE and restored in a fresh browser via "Вставити код"');

  /* X6 (пункт 4): великі, пошкоджені, застарілі файли */
  const Z = await open(9400030, 'Zed', seedOf([mkp(1, 'AA', '0001', 'KX', 0, 0)])); const zRaw = JSON.stringify(LOCAL(await ls(Z.pg))); await saveTab(Z.pg);
  const rejects = async (txt, why, viaPaste) => { if (viaPaste) { await Z.pg.evaluate(() => { const t = document.querySelector('#svText'); if (!t) document.querySelector('[data-act=svPaste]').click(); }); await Z.pg.waitForTimeout(150); await Z.pg.locator('#svText').evaluate((el, v) => { el.value = v; }, txt); await Z.pg.click('[data-act=svCheck]'); await Z.pg.waitForTimeout(700); } else await feed(Z.pg, txt);
    const v = await Z.pg.textContent('#view'); assert.ok(v.includes('Імпорт відхилено') || v.includes('завеликий'), why + ': ' + v.slice(0, 150)); assert.equal(await Z.pg.locator('#svPreview').count(), 0, why); assert.equal(JSON.stringify(LOCAL(await ls(Z.pg))), zRaw, why); assert.equal((await bks(Z.pg)).length, 0, why); };
  const big = JSON.parse(seedOf([mkp(1, 'AA', '0001', 'KX', 0, 0)]));
  await rejects('x'.repeat(1500001), 'file > limit'); await rejects('x'.repeat(2500000), 'file 2.5 MB');
  await rejects('{"app":"autonomer-ua","kind":"local-save","fmt":1,"save":' + ' '.repeat(1500000) + '{}}', 'padded huge');
  await rejects('y'.repeat(1600000), 'huge pasted code', true);
  const garage501 = Array.from({ length: 501 }, (_, i) => mkp(i + 1, 'AA', String(1000 + i), 'KX', 0, 0)); await rejects(env({ ...big, garage: garage501, next: 900 }), '501 plates');
  await rejects(env(big, { fmt: 0 }), 'fmt 0 (outdated/invalid)'); await rejects(env(big, { fmt: 2 }), 'fmt 2 (newer)'); await rejects(env(big, { fmt: '1' }), 'fmt string');
  await rejects(JSON.stringify(big), 'raw localStorage dump'); assert.ok((await Z.pg.textContent('#view')).includes('сирий'));
  await rejects(fs.readFileSync(F.file, 'utf8').slice(0, -50), 'truncated tail'); await rejects((() => { const o = JSON.parse(fs.readFileSync(F.file, 'utf8')); o.save.coins += 1; return JSON.stringify(o); })(), 'edited after export');
  await rejects('\u0000\u0001\u0002binary', 'binary junk'); await rejects('null', 'json null'); await rejects('"string"', 'json string');
  ok('X6 oversize (1.5 MB+ file and pasted), 501 plates, fmt 0/2/string, raw dump, truncated, edited, binary and null files: all rejected, local save byte-identical, no backup');
  const garage500 = Array.from({ length: 500 }, (_, i) => mkp(i + 1, 'AA', String(1000 + i), 'KX', 0, 0)); await feed(Z.pg, env({ ...big, garage: garage500, next: 900 }));
  assert.equal(await Z.pg.locator('#svPreview').count(), 1); await Z.pg.click('[data-act=svImpCancel]'); ok('X6 boundary: 500 plates is accepted (preview), 501 rejected');
  // старий (мінімальний) формат: лише coins+garage, без нових полів → приймається, гра стартує без помилок і дозаповнює значення
  const old = { coins: 321, garage: [{ id: 1, c: 'OA', d: '1234', s: 'AB', t: 0, r: 3 }] };
  const Y = await open(9400031, 'Yan', ''); await saveTab(Y.pg); await feed(Y.pg, env(old)); const e0 = errs.length;
  await Promise.all([Y.pg.waitForEvent('load', { timeout: 10000 }), Y.pg.click('[data-act=svImpGo]')]); await Y.pg.waitForTimeout(1800);
  const ys = await ls(Y.pg); assert.equal(ys.coins >= 321, true); assert.equal(ys.garage.length, 1); assert.ok(ys.garage[0].v > 0 && Array.isArray(ys.cnt) && ys.slots.length === 3 && ys.q); assert.equal(errs.length, e0);
  await tab(Y.pg, 'garage'); assert.ok((await Y.pg.textContent('#view')).includes('1234')); ok('X6 old-version minimal save (only coins+garage) is accepted; the game fills defaults and runs without errors');

  assert.equal(errs.length, 0, JSON.stringify(errs)); await br.close(); srv.kill(); console.log('XDEVICE E2E PASSED', n);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
