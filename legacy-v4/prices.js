// Ціни генерації номерів за регіонами. РЕДАГУЙТЕ ТУТ (онлайн). Локальні ціни задаються окремо в HTML (PRICES_LOCAL).
// Ціна визначається так: byCode[код] → byRegion[назва регіону] → pickDefault (код обрано вручну) або randomDefault (випадковий).
// ПРИКЛАД: AI і KA нижче — приклади з постановки, змініть або приберіть на свій розсуд.
import { REGIONS } from './gen.js';

export const ONLINE_PRICES = {
  randomDefault: 100,   // випадковий регіон
  pickDefault: 160,     // регіон (код) обрано вручну
  byRegion: {},         // напр. { 'Київ': 500, 'Львівська область': 250 }
  byCode: { AI: 1000, KA: 2000 },
};

export const regionOfCode = (c) => REGIONS.findIndex((R) => R.c.includes(c));
const has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
export function priceOf(cfg, code, pick) {
  const r = regionOfCode(code);
  if (r < 0) return null;
  if (has(cfg.byCode, code)) return cfg.byCode[code];
  if (has(cfg.byRegion, REGIONS[r].n)) return cfg.byRegion[REGIONS[r].n];
  return pick ? cfg.pickDefault : cfg.randomDefault;
}
/** Перевірка конфігурації при завантаженні: ціни — невід'ємні цілі, коди й регіони існують. */
export function assertPrices(cfg) {
  const okp = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e9;
  if (!okp(cfg.randomDefault) || !okp(cfg.pickDefault)) throw new Error('prices: bad default');
  for (const [k, v] of Object.entries(cfg.byCode || {})) if (regionOfCode(k) < 0 || !okp(v)) throw new Error('prices: bad code ' + k);
  const names = REGIONS.map((R) => R.n);
  for (const [k, v] of Object.entries(cfg.byRegion || {})) if (!names.includes(k) || !okp(v)) throw new Error('prices: bad region ' + k);
}
assertPrices(ONLINE_PRICES);
