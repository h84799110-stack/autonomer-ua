# Автономер UA — онлайн-экономика (v6: v5 + защита от дублей между устройствами)
GitHub Pages serves `index.html`. Cloudflare Worker and D1 are deployed separately; this repo does not deploy the Worker or apply migrations. Never commit `BOT_TOKEN`; tests use a fake token.

**Начните с:** `V6-REPORT.md` (что нашли и исправили после v5) · `ANDROID-WEBVIEW-MANUAL-TEST.md` · `testkit/INSTRUCTION-D1-TEST.md` и `testkit/d1-test-run.sh` (только для отдельной ТЕСТОВОЙ D1) · `SAVE-AND-PROFILE.md` (что сделано в v5, ограничения) · `TEST-REPORT.md` (результаты) · `ROLLBACK.md` (миграции 002 и 003, откат) · `TEST-PLAN-D1-TELEGRAM.md` (план для настоящей D1 и Telegram) · `AUDIT-REPORT-v4.md` (аудит предыдущего этапа).

Worker: `ox.js`, `gen.js`, `prices.js`, `schema.sql` (только новые `ox_*`, включая `ox_profile`), `migrate-add-pub.sql`, `migrate-002-import.sql`, `migrate-003-profile.sql` (+ `rollback-002-import.sql`, `rollback-003-profile.sql`); подключение — `wrap.js` / `index.example.js`. Клиент для GitHub Pages — `index.html`; `avtonomer-ua-online.html` сохраняется как исходник браузерных тестов.
CORS: по умолчанию только https://h84799110-stack.github.io; `ALLOWED_ORIGINS` перевизначає.

Тесты (Node 22, без сети, SQLite-эмуляция D1 — НЕ настоящая D1): `npm test` (worker 69, audit 20, migration 15, profile 27, isolation 2, integration 6); `npm run e2e` (e2e, audit-e2e 11, save-e2e 21, xdevice-e2e 13; Playwright; `server.mjs` сам стартует и отдаёт игру на http://127.0.0.1:8787/game.html).
