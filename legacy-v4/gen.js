// Серверна генерація онлайн-номерів. Клієнт не передає ні редкість, ні ціну, ні теги.
// Логіка повторює локальну гру, але працює тільки на Worker із криптографічним random.

const rbuf = new Uint32Array(1);
const ri = (n) => { crypto.getRandomValues(rbuf); return rbuf[0] % n; };
const rf = () => { crypto.getRandomValues(rbuf); return rbuf[0] / 4294967296; };
const pick = (a) => a[ri(a.length)];
const rdg = (n) => String(ri(Math.pow(10, n))).padStart(n, '0');

export const L = ['A', 'B', 'C', 'E', 'H', 'I', 'K', 'M', 'O', 'P', 'T', 'X'];
export const TIERS = [
  { n: 'Звичайний', w: 74, base: 20 },
  { n: 'Незвичайний', w: 19, base: 80 },
  { n: 'Рідкісний', w: 5.5, base: 300 },
  { n: 'Епічний', w: 1.2, base: 1400 },
  { n: 'Легендарний', w: 0.28, base: 7000 },
  { n: 'Міфічний', w: 0.02, base: 40000 },
];
export const REGIONS = [
  ['Київ', ['AA', 'KA', 'TA', 'IA']], ['Київська область', ['AI', 'KI', 'TI', 'II']],
  ['Вінницька область', ['AB', 'KB', 'TB', 'IB']], ['Волинська область', ['AC', 'KC', 'TC', 'IC']],
  ['Дніпропетровська область', ['AE', 'KE', 'TE', 'IE']], ['Донецька область', ['AH', 'KH', 'TH', 'IH']],
  ['Житомирська область', ['AM', 'KM', 'TM', 'IM']], ['Закарпатська область', ['AO', 'KO', 'TO', 'IO']],
  ['Запорізька область', ['AP', 'KP', 'TP', 'IP']], ['Івано-Франківська область', ['AT', 'KT', 'TT', 'IT']],
  ['Харківська область', ['AX', 'KX', 'TX', 'IX']], ['АР Крим', ['AK', 'KK', 'TK', 'IK']],
  ['Кіровоградська область', ['BA', 'HA', 'EA', 'OA']], ['Луганська область', ['BB', 'HB', 'EB', 'OB']],
  ['Львівська область', ['BC', 'HC', 'EC', 'OC']], ['Миколаївська область', ['BE', 'HE', 'EE', 'OE']],
  ['Одеська область', ['BH', 'HH', 'EH', 'OH']], ['Полтавська область', ['BI', 'HI', 'EI', 'OI']],
  ['Рівненська область', ['BK', 'HK', 'EK', 'OK']], ['Сумська область', ['BM', 'HM', 'EM', 'OM']],
  ['Тернопільська область', ['BO', 'HO', 'EO', 'OO']], ['Херсонська область', ['BT', 'HT', 'ET', 'OT']],
  ['Хмельницька область', ['BX', 'HX', 'EX', 'OX']], ['Черкаська область', ['CA']],
  ['Чернігівська область', ['CB']], ['Чернівецька область', ['CE']], ['Севастополь', ['CH']],
].map((r) => ({ n: r[0], c: r[1] }));

export const SP = {
  taxi: { n: 'Таксі', t: 1, w: 30 }, bus: { n: 'Автобус', t: 1, w: 30 },
  ems: { n: 'Лікарі', t: 2, w: 14 }, army: { n: 'Військові', t: 2, w: 10 },
  fire: { n: 'Пожежники', t: 3, w: 7 }, police: { n: 'Поліція', t: 3, w: 7 },
  dip: { n: 'Дипломатичний', t: 4, w: 1.6 }, gov: { n: 'Уряд', t: 5, w: 0.4 },
};
const SPK = Object.keys(SP);
export const SPCH = 0.04;

const TG = { s4: 'Чотири однакові цифри', n1: 'Номер №1', low: 'Малий номер', seq: 'Цифри по порядку', y91: 'Рік Незалежності', k: 'Кругла тисяча', pal: 'Дзеркальний номер', abab: 'Повтор пари', aabb: 'Дві пари', tri: 'Три однакові цифри', h: 'Круглі сотні', l0: 'Нулі на початку', a3: 'Три цифри підряд', dbl: 'Подвійна серія', mt: 'Серія як код регіону' };

export function evaluate(code, dg, s) {
  const d = dg.split('').map(Number), tg = [];
  const add = (k, t) => tg.push({ l: TG[k], t });
  const up = d.every((x, i) => i === 0 || x - d[i - 1] === 1), dn = d.every((x, i) => i === 0 || d[i - 1] - x === 1);
  if (new Set(d).size === 1) add('s4', 4);
  else if (dg === '0001') add('n1', 4);
  else if (/^000\d$/.test(dg)) add('low', 3);
  else if (up || dn) add('seq', 3);
  else if (dg === '1991') add('y91', 2);
  else if (/^[1-9]000$/.test(dg)) add('k', 2);
  else if (d[0] === d[3] && d[1] === d[2]) add('pal', 2);
  else if (d[0] === d[2] && d[1] === d[3]) add('abab', 2);
  else if (d[0] === d[1] && d[2] === d[3]) add('aabb', 2);
  else if (/(\d)\1\1/.test(dg)) add('tri', 2);
  else if (/00$/.test(dg)) add('h', 1);
  else if (/^00/.test(dg)) add('l0', 1);
  else if (/012|123|234|345|456|567|678|789|987|876|765|654|543|432|321|210/.test(dg)) add('a3', 1);
  if (s[0] === s[1]) add('dbl', 1);
  if (s === code) add('mt', 2);
  let t = tg.reduce((m, x) => Math.max(m, x.t), 0);
  if (tg.filter((x) => x.t >= 2).length >= 2) t = Math.min(5, t + 1);
  return { t, tg };
}
function h32(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function plateValue(c, d, s, t, ntags) {
  const f = 0.85 + ((h32(c + d + s) % 1000) / 1000) * 0.5, ex = Math.max(0, ntags - 1) * 0.12;
  return Math.max(5, Math.round(TIERS[t].base * f * (1 + ex)));
}
export const spValue = (k, c, d, s) => Math.round(plateValue(c, d, s, SP[k].t, 1) * 1.5);

const other = (a) => (a + 1 + ri(9)) % 10;
const palD = () => { const a = ri(10), b = other(a); return '' + a + b + b + a; };
const abD = () => { const a = ri(10), b = other(a); return '' + a + b + a + b; };
const aaD = () => { const a = ri(10), b = other(a); return '' + a + a + b + b; };
const triD = () => { const a = ri(10), b = other(a); return ri(2) ? '' + a + a + a + b : '' + b + a + a + a; };
const dblL = () => { const x = pick(L); return x + x; };
const rs = () => { const a = pick(L); let b; do { b = pick(L); } while (b === a); return a + b; };
const G = {
  0: [() => ({ d: rdg(4) })],
  1: [() => ({ d: rdg(2) + '00' }), () => ({ d: '00' + rdg(2) }),
    () => { const s = ri(8), t = '' + s + (s + 1) + (s + 2); return { d: ri(2) ? t + ri(10) : ri(10) + t }; },
    () => ({ d: rdg(4), s: 'dbl' })],
  2: [() => ({ d: triD() }), () => ({ d: palD() }), () => ({ d: abD() }), () => ({ d: aaD() }),
    () => ({ d: '1991' }), () => ({ d: (1 + ri(9)) + '000' }), () => ({ d: rdg(4), s: 'm' })],
  3: [() => ({ d: '000' + (2 + ri(8)) }),
    () => { const s = ri(7); return { d: '' + s + (s + 1) + (s + 2) + (s + 3) }; },
    () => { const s = 3 + ri(7); return { d: '' + s + (s - 1) + (s - 2) + (s - 3) }; },
    () => ({ d: palD(), s: 'm' }), () => ({ d: triD(), s: 'm' })],
  4: [() => ({ d: '0001' }), () => ({ d: String(1 + ri(9)).repeat(4) })],
  5: [() => ({ d: '0001', s: 'm' }), () => ({ d: String(1 + ri(9)).repeat(4), s: 'm' })],
};

/** Повертає {c,d,s,sp,t,r,tg[],v}. Усі поля обчислює сервер. */
export function makeOnlinePlate(forcedRegion, forcedCode) {
  const fcode = typeof forcedCode === 'string' ? forcedCode : null;
  const fixed = fcode ? REGIONS.findIndex((R) => R.c.includes(fcode)) : (Number.isInteger(forcedRegion) ? forcedRegion : null);
  if (rf() < SPCH) {
    let r = rf() * 100, k = SPK[0];
    for (const key of SPK) { r -= SP[key].w; if (r < 0) { k = key; break; } }
    const rg = fixed ?? ri(REGIONS.length), c = fcode || pick(REGIONS[rg].c), d = rdg(4), s = rs();
    return { c, d, s, sp: k, t: SP[k].t, r: rg, tg: [SP[k].n], v: spValue(k, c, d, s) };
  }
  let r = rf() * 100, t = 0;
  for (; t < 5; t++) { r -= TIERS[t].w; if (r < 0) break; }
  for (let i = 0; i < 400; i++) {
    const o = pick(G[t])(), rg = fixed ?? ri(REGIONS.length), c = fcode || pick(REGIONS[rg].c);
    const s = o.s === 'dbl' ? dblL() : o.s === 'm' ? c : rs();
    const ev = evaluate(c, o.d, s);
    if (ev.t === t || i === 399) {
      return { c, d: o.d, s, sp: null, t: ev.t, r: rg, tg: ev.tg.map((x) => x.l), v: plateValue(c, o.d, s, ev.t, ev.tg.length) };
    }
  }
}

/** Оцінка номера, який прислав клієнт для переносу. Сервер сам рахує редкість, теги й ціну; усе, що клієнт «заявив», ігнорується. */
export function appraise(c, d, s, spKey) {
  if (typeof c !== 'string' || typeof d !== 'string' || typeof s !== 'string') return null;
  if (!/^[A-Z]{2}$/.test(c) || !/^\d{4}$/.test(d) || !/^[A-Z]{2}$/.test(s)) return null;
  if (!L.includes(s[0]) || !L.includes(s[1])) return null;
  const r = REGIONS.findIndex((R) => R.c.includes(c));
  if (r < 0) return null;
  if (spKey != null && spKey !== '') {
    if (typeof spKey !== 'string' || !Object.prototype.hasOwnProperty.call(SP, spKey)) return null;
    return { c, d, s, sp: spKey, t: SP[spKey].t, r, tg: [SP[spKey].n], v: spValue(spKey, c, d, s) };
  }
  const ev = evaluate(c, d, s);
  return { c, d, s, sp: null, t: ev.t, r, tg: ev.tg.map((x) => x.l), v: plateValue(c, d, s, ev.t, ev.tg.length) };
}

/** Випадковий код регіону (рівномірно по регіонах, потім по кодах регіону). */
export function rollCode() { const R = REGIONS[ri(REGIONS.length)]; return pick(R.c); }
