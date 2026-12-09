import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
/** Обгортка над node:sqlite, що імітує інтерфейс D1 (prepare/bind/first/all/run/batch з відкатом). */
export function wrapD1(s) {
  const stmt = (sql, args = []) => ({
    sql, args,
    bind(...a) { return stmt(sql, a); },
    _run() { const p = s.prepare(sql); return /^\s*(SELECT|WITH)/i.test(sql) ? { results: p.all(...args) } : (p.run(...args), { results: [] }); },
    async first() { return s.prepare(sql).get(...args) ?? null; },
    async all() { return { results: s.prepare(sql).all(...args) }; },
    async run() { return this._run(); },
  });
  return {
    _s: s,
    prepare: (sql) => stmt(sql),
    async batch(list) {
      s.exec('BEGIN');
      try { const out = list.map((x) => x._run()); s.exec('COMMIT'); return out; }
      catch (e) { s.exec('ROLLBACK'); throw e; }
    },
  };
}
export function makeD1(schemaPath) {
  const s = new DatabaseSync(':memory:');
  s.exec(fs.readFileSync(schemaPath, 'utf8'));
  return wrapD1(s);
}
