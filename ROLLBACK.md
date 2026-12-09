# Миграция `migrate-002-import.sql` и безопасный откат
Ничего не выполнялось. Все шаги — только после вашего согласия. Проверено на SQLite-эмуляторе (`test-migration.mjs`), на настоящей D1 — нет.

## Что делает миграция
Добавляет в `ox_plates` два столбца (`origin TEXT NOT NULL DEFAULT 'mint'`, `op TEXT`) и два индекса. Таблицы players/listings/transactions/bids и остальные `ox_*` не затрагиваются.

## Перед миграцией
1. Резервная копия: `wrangler d1 export <DB> --remote --output=backup-before-002.sql` (и/или запомнить bookmark Time Travel: `wrangler d1 time-travel info <DB>`).
2. Проверка текущей схемы: `wrangler d1 execute <DB> --remote --command "PRAGMA table_info(ox_plates)"`. Если столбцы `origin`/`op` уже есть — миграцию НЕ запускать (ALTER упадёт, это безопасно, но лишнее). Если таблицы нет — выполнять `schema.sql`, а не миграцию.
3. Если нет столбца `pub` в `ox_players` — сначала `migrate-add-pub.sql`.

## Порядок выката
1. Миграция `migrate-002-import.sql`.
2. Только потом новый Worker (до миграции `/import` возвращает 500 и ничего не меняет — проверено; `/mint` работает).

## Откат
1. Сначала вернуть предыдущую версию Worker (без `/import`, `/quote`).
2. Затем выполнить `rollback-002-import.sql` (DROP INDEX ×2, DROP COLUMN `op`, `origin`).
3. Сохраняется: все номера (в т.ч. импортированные), балансы, лоты, ставки, журнал (строки `kind='import'` остаются). Теряются только метки `origin` и ключи `op`.
4. Повторный запуск отката безопасно падает (столбцов уже нет).
5. Полный откат данных — только из бэкапа/Time Travel и только с вашего решения.

## Что проверить на настоящей D1
`ALTER TABLE … DROP COLUMN` поддерживается D1 (SQLite ≥ 3.35), но на реальной базе это не запускалось. Сначала прогнать на отдельной тестовой D1 (см. `TEST-PLAN-D1-TELEGRAM.md`, блок A).


---
# Миграция `migrate-003-profile.sql` (v5) и откат
Ничего не выполнялось. Проверено на SQLite-эмуляторе (`test-profile.mjs`, блок A), на настоящей D1 — нет.

**Что делает:** только `CREATE TABLE IF NOT EXISTS ox_profile` + 2 индекса. Ни одна существующая таблица (players/listings/transactions/bids, ox_players/ox_plates/ox_listings/ox_bids/ox_ledger/ox_inbox) не меняется — тест сравнивает все строки до и после. Повторный запуск безопасен.

**Порядок выката:** (1) бэкап (`wrangler d1 export … --output=backup-before-003.sql`); (2) `PRAGMA`/`.tables` — убедиться, что `ox_profile` ещё нет; (3) миграция 003; (4) новый Worker (`ox.js`); (5) клиент. Новый Worker без миграции продолжает обслуживать все старые маршруты; `/profile`, `/profile/local`, `/localboard` отвечают 500 без изменения данных, `/player` отдаёт `local:null` (проверено).

**Откат:** (1) вернуть Worker v4; (2) `rollback-003-profile.sql` (DROP INDEX ×2, DROP TABLE ox_profile). Теряется только содержимое `ox_profile`: копия имени/username/языка, снимок онлайн-статистики (пересчитывается из `ox_*`) и НЕпроверенные снимки локальной игры (они остаются в сохранениях игроков). Балансы, номера, лоты, журнал не затрагиваются (проверено). Повторный откат безопасен.
