# Проверка миграций v6 на отдельной тестовой базе Cloudflare D1

> Статус: **инструкция, ничего не запускалось.** Скрипт проверен только на «сухом прогоне» и на защитах (отказы работают), а также ранее на SQLite-эмуляторе. На настоящей D1 и с реальным `wrangler` он **не выполнялся** — первый запуск делаете вы. Возможны мелкие отличия формата вывода wrangler (см. «Если что-то пошло не так»).

## Что трогаем и что нет
| Трогаем | НЕ трогаем |
|---|---|
| новая пустая база `ox-test-v6` | основная база `autonomer-ua-db` |
| пустая папка `~/ox-d1-test` | рабочий Worker, его `wrangler.toml`, его секреты |
| | GitHub Pages и репозиторий |
Токены, `BOT_TOKEN`, `CLOUDFLARE_API_TOKEN` не нужны и нигде не вводятся и не печатаются. Авторизация — только через `wrangler login` в браузере.

## 0. Подготовка
1. Распакуйте набор (`v6-testkit.zip`) в **любую папку, не являющуюся папкой Worker/репозитория**, например `~/v6-testkit`.
2. Нужен Node 18+ (`node -v`) и интернет для `npx wrangler`.
3. `npx wrangler login` (откроется браузер) → `npx wrangler whoami` — убедитесь, что аккаунт тот, который вы ожидаете. Если у вас несколько аккаунтов — запомните нужный ID.

## 1. Рабочая папка с отдельным конфигом
Это главное средство безопасности: wrangler берёт привязку базы из конфига **текущей папки**. Пустая папка = в ней нет основной базы.
```bash
mkdir -p ~/ox-d1-test && cd ~/ox-d1-test
ls -A          # должно быть пусто
```

## 2. Запомнить состояние основной базы (только метаданные, данные не читаются)
```bash
npx wrangler d1 info autonomer-ua-db --json > ~/main-db-before.json
```
(Если не хотите даже этого — пропустите; тогда сравнение в п. 8 делайте по панели Cloudflare.) Команда `info` показывает размер, число таблиц и uuid, но не читает строки.

## 3. Создать тестовую базу
```bash
npx wrangler d1 create ox-test-v6
```
В выводе будет `database_id` (UUID). **Скопируйте его** и сохраните в переменную:
```bash
export TESTID=<вставьте-uuid-из-вывода>
npx wrangler d1 list            # найдите обе базы: ox-test-v6 и autonomer-ua-db — у них РАЗНЫЕ uuid
npx wrangler d1 info ox-test-v6 # uuid должен равняться $TESTID
echo "$TESTID"
```
Если у `ox-test-v6` и `autonomer-ua-db` uuid совпал — **остановитесь** (так быть не может, значит что-то не так в аккаунте).

## 4. Конфиг только для тестовой базы
Создайте `~/ox-d1-test/wrangler.toml` (не копируйте конфиг рабочего Worker):
```toml
name = "ox-test-scratch"
compatibility_date = "2026-01-01"

[[d1_databases]]
binding = "DB"
database_name = "ox-test-v6"
database_id = "<тот же uuid>"
```
Проверка, что основной базы в конфиге нет:
```bash
grep -c "autonomer-ua-db" wrangler.toml   # ожидается 0
grep -n "database_" wrangler.toml          # одна база, ox-test-v6
```
Деплоить этот конфиг **не нужно и нельзя** (`wrangler deploy` в этой папке не запускаем).

## 5. Запуск скрипта (три шага, от безопасного к реальному)
Скрипт лежит в `~/v6-testkit`, запускаем из `~/ox-d1-test`.

**5.1. Локальный прогон** (облако не затрагивается, создаётся локальная копия в `.wrangler/`):
```bash
bash ~/v6-testkit/d1-test-run.sh ox-test-v6 local
```
**5.2. Сухой прогон remote** — печатает команды, ничего не выполняет:
```bash
DRY_RUN=1 EXPECT_DB_ID=$TESTID CONFIRM_TEST_DB=ox-test-v6 bash ~/v6-testkit/d1-test-run.sh ox-test-v6 remote | grep "npx wrangler"
```
Во всех строках должно быть `d1 execute ox-test-v6 --remote`, и нигде — `autonomer-ua-db`.
**5.3. Реальный remote-прогон** (только на тестовой базе):
```bash
EXPECT_DB_ID=$TESTID CONFIRM_TEST_DB=ox-test-v6 bash ~/v6-testkit/d1-test-run.sh ox-test-v6 remote | tee ~/d1-test-result.txt
```
Ожидаемо: блоки A–G, в каждом строки `OK: …`, в конце «ГОТОВО». Любая строка `ОШИБКА`/`ОТКАЗ` — стоп, пришлите вывод.

## 6. Как убедиться, что работали именно с тестовой базой
Скрипт сам защищается пятью способами (любой → отказ ДО изменений):
1. имя обязано быть `ox-test-…`, имя `autonomer-ua-db` отвергается;
2. `wrangler.toml/json/jsonc` в текущей папке не должен содержать `autonomer-ua-db`;
3. для remote нужны `CONFIRM_TEST_DB=<то же имя>` и `EXPECT_DB_ID=<uuid>`;
4. uuid обязан присутствовать в выводе `wrangler d1 info ox-test-v6` — иначе отказ;
5. remote-база обязана быть **пустой** (0 таблиц). У рабочей базы таблицы есть → скрипт откажется и ничего не изменит.

Независимые проверки вручную (вне скрипта):
```bash
npx wrangler d1 info ox-test-v6 --json          # uuid = $TESTID, число таблиц > 0 (появились после прогона)
npx wrangler d1 info autonomer-ua-db --json > ~/main-db-after.json
diff ~/main-db-before.json ~/main-db-after.json && echo "основная база: метаданные не изменились"
```
Различия допустимы только в `read_queries/write_queries`‑подобных счётчиках, если они есть в выводе; **число таблиц и размер файла должны совпасть**. Дополнительно в панели Cloudflare → Workers & Pages → D1 → `autonomer-ua-db` → вкладка Metrics: за время теста не должно быть записей.

Ограничение: пункт 5 скрипта и сравнение `info` — защита от ошибки, а не криптографическое доказательство; поэтому п. 1–4 раздела 0–4 (пустая папка, uuid, grep) обязательны.

## 7. Проверка результата
После успешного прогона база остаётся в состоянии «как у v2 + живые данные» (шаг G откатил всё до v2).
```bash
npx wrangler d1 execute ox-test-v6 --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
npx wrangler d1 execute ox-test-v6 --remote --command "SELECT COUNT(*) AS players FROM players"          # 2
npx wrangler d1 execute ox-test-v6 --remote --command "SELECT COUNT(*) AS ox_players FROM ox_players"    # 2
npx wrangler d1 execute ox-test-v6 --remote --command "SELECT pub, balance FROM ox_players ORDER BY pub" # u_seedA 4000, u_seedB 6000
npx wrangler d1 execute ox-test-v6 --remote --command "PRAGMA table_info(ox_plates)"                      # нет колонок origin/op (откат 002 выполнен)
npx wrangler d1 execute ox-test-v6 --remote --command "SELECT name FROM sqlite_master WHERE name LIKE 'ox_profile%'"  # пусто
npx wrangler d1 time-travel info ox-test-v6                                                               # bookmark — точка восстановления
```
Чтобы посмотреть состояние **после** миграций (а не после отката), выполните вручную в тестовой базе:
```bash
S=~/v6-testkit/sql
for f in migrate-002-import migrate-003-profile; do npx wrangler d1 execute ox-test-v6 --remote --file=$S/$f.sql; done
npx wrangler d1 execute ox-test-v6 --remote --command "PRAGMA table_info(ox_plates)"   # есть origin и op
npx wrangler d1 execute ox-test-v6 --remote --command "SELECT name FROM sqlite_master WHERE name LIKE 'ox_%' ORDER BY name"
```
Этот шаг тоже только на `ox-test-v6` (имя указано явно в каждой команде, конфиг в папке — тестовый).

## 8. Резервная копия и безопасное удаление
```bash
npx wrangler d1 export ox-test-v6 --remote --output ~/ox-test-v6-final.sql   # сохранить результат (по желанию)
npx wrangler d1 list                                                         # убедиться, что видите обе базы
npx wrangler d1 delete ox-test-v6                                            # спросит подтверждение; вводите вручную, без -y
npx wrangler d1 list                                                         # ox-test-v6 исчезла, autonomer-ua-db на месте
npx wrangler d1 info autonomer-ua-db --json > ~/main-db-after2.json && diff ~/main-db-before.json ~/main-db-after2.json
rm -rf ~/ox-d1-test                                                           # локальная пустая папка (включая .wrangler)
```
Перед `delete` перечитайте имя в команде: должно быть `ox-test-v6`. Ключ `-y/--skip-confirmation` не используйте.

## 9. Если что-то пошло не так
- «ОТКАЗ … таблицы уже есть» — база не пустая; либо вы указали не тот uuid/имя. Ничего не изменено. Удалите и создайте тестовую заново.
- Формат вывода `--json` отличается и скрипт не находит поля (`fp`, `cols`, `n`) → шаги будут падать на сравнении. Это неисправность скрипта, а не базы: пришлите вывод, исправление пойдёт в новый набор (v6-testkit-2). Основной базе это не вредит — команды адресованы только `ox-test-v6`.
- Возможное ограничение D1: табличная функция `pragma_table_info(...)` в `SELECT` может не поддерживаться. Тогда `cols` не сработает; запасной вариант — сравнить вручную `PRAGMA table_info(ox_plates)` до и после (п. 7).
- Лимиты D1: файл за раз ≤ 5 000 000 байт — наши SQL намного меньше.
- Нельзя: `wrangler deploy`, `wrangler secret put`, `d1 execute autonomer-ua-db …`, `d1 migrations apply` в папке Worker.
