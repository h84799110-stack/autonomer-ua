#!/usr/bin/env bash
# Проверка миграций 002/003 и откатов на ОТДЕЛЬНОЙ ТЕСТОВОЙ базе Cloudflare D1 (набор v6-testkit, усиленная защита).
# Скрипт сам НИЧЕГО не запускается: его запускаете вы по INSTRUCTION-D1-TEST.md. Токены/BOT_TOKEN не нужны и не читаются.
#
#   ./d1-test-run.sh <имя-базы> local                      — локальная копия wrangler (безопасно, облако не затрагивается)
#   EXPECT_DB_ID=<uuid> CONFIRM_TEST_DB=<имя-базы> ./d1-test-run.sh <имя-базы> remote
#   DRY_RUN=1 ./d1-test-run.sh <имя-базы> remote           — только напечатать команды (проверки защиты тоже печатаются)
#
# Защиты (любая → отказ, ничего не выполняется):
#  1) имя базы должно соответствовать ^ox-test-[a-z0-9-]+$ и не быть основной (autonomer-ua-db);
#  2) в текущей папке wrangler.toml/jsonc не должен упоминать autonomer-ua-db;
#  3) remote: нужны CONFIRM_TEST_DB=<то же имя> и EXPECT_DB_ID=<uuid из `wrangler d1 create`>; uuid должен найтись в `wrangler d1 info`;
#  4) remote: база должна быть ПУСТОЙ (0 таблиц) — у основной базы таблицы есть, поэтому она будет отвергнута.
set -euo pipefail
DB="${1:?укажите имя ТЕСТОВОЙ базы (ox-test-…)}"; MODE="${2:-local}"
MAIN_DB="autonomer-ua-db"
[[ "$DB" =~ ^ox-test-[a-z0-9-]+$ ]] || { echo "ОТКАЗ: имя базы должно иметь вид ox-test-<что-то> (строчные буквы, цифры, дефис)"; exit 2; }
[ "$DB" != "$MAIN_DB" ] || { echo "ОТКАЗ: это основная база"; exit 2; }
for f in wrangler.toml wrangler.json wrangler.jsonc; do
  if [ -f "$f" ] && grep -q "$MAIN_DB" "$f"; then echo "ОТКАЗ: в ./$f упомянута основная база $MAIN_DB. Запускайте из отдельной пустой папки (см. инструкцию)."; exit 2; fi
done
DIR="$(cd "$(dirname "$0")" && pwd)"; SQLD="${SQL_DIR:-$DIR/sql}"
for f in legacy-v2-schema.sql migrate-002-import.sql rollback-002-import.sql migrate-003-profile.sql rollback-003-profile.sql; do [ -f "$SQLD/$f" ] || { echo "ОТКАЗ: нет $SQLD/$f"; exit 2; }; done
if [ "$MODE" = remote ]; then
  [ "${CONFIRM_TEST_DB:-}" = "$DB" ] || { echo "ОТКАЗ: для remote задайте CONFIRM_TEST_DB=$DB"; exit 2; }
  [[ "${EXPECT_DB_ID:-}" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || { echo "ОТКАЗ: задайте EXPECT_DB_ID=<uuid тестовой базы из 'wrangler d1 create'>"; exit 2; }
  FLAG=--remote
elif [ "$MODE" = local ]; then FLAG=--local
else echo "ОТКАЗ: режим local или remote"; exit 2; fi
DRY="${DRY_RUN:-}"
wr() { if [ "$DRY" = 1 ]; then echo "+ npx wrangler $*" >&2; echo '[{"results":[{"n":0,"fp":"DRY","cols":"DRY"}]}]'; else npx wrangler "$@"; fi; }
run() { wr d1 execute "$DB" $FLAG "$@"; }
one() { grep -Eo "\"$1\": *(\"[^\"]*\"|[0-9]+)" | head -1 | sed -E 's/^[^:]*: *//; s/"//g' || true; }   # достаёт значение поля из --json вывода
if [ "$MODE" = remote ]; then
  echo "=== Проверка, что цель — именно тестовая база"
  INFO="$(wr d1 info "$DB" 2>&1 || true)"; echo "$INFO" | head -20
  if [ "$DRY" != 1 ]; then echo "$INFO" | grep -q "$EXPECT_DB_ID" || { echo "ОТКАЗ: uuid $EXPECT_DB_ID не найден в 'wrangler d1 info $DB'. Это не та база."; exit 3; }; fi
  N="$(run --json --command "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'" 2>&1 | one n)"
  if [ "$DRY" != 1 ]; then [ "$N" = 0 ] || { echo "ОТКАЗ: в базе уже есть таблицы (n='$N'). Тестовая база должна быть пустой. Скрипт остановлен, ничего не изменено."; exit 3; }; fi
  echo "OK: база пуста, uuid совпал."
fi
sqlf() { run --file="$1" >/dev/null; }
FPQ1="SELECT 'players:'||COUNT(*)||':'||COALESCE(SUM(balance),0) AS fp FROM players UNION ALL SELECT 'listings:'||COUNT(*) FROM listings UNION ALL SELECT 'transactions:'||COUNT(*) FROM transactions UNION ALL SELECT 'bids:'||COUNT(*) FROM bids UNION ALL SELECT 'ox_players:'||COUNT(*)||':'||COALESCE(SUM(balance),0) FROM ox_players"

FPQ2="SELECT 'ox_plates:'||COUNT(*)||':'||COALESCE(SUM(value),0) AS fp FROM ox_plates UNION ALL SELECT 'ox_listings:'||COUNT(*) FROM ox_listings UNION ALL SELECT 'ox_ledger:'||COUNT(*)||':'||COALESCE(SUM(delta),0) FROM ox_ledger UNION ALL SELECT 'ox_inbox:'||COUNT(*) FROM ox_inbox UNION ALL SELECT 'ox_bids:'||COUNT(*) FROM ox_bids"

fp() {
  A="$(run --json --command "$FPQ1" 2>&1 | grep -Eo '"fp": *"[^"]*"' | sed -E 's/.*"fp": *"([^"]*)"/\1/' | paste -sd '|' -)"
  B="$(run --json --command "$FPQ2" 2>&1 | grep -Eo '"fp": *"[^"]*"' | sed -E 's/.*"fp": *"([^"]*)"/\1/' | paste -sd '|' -)"
  echo "$A|$B"
}
cols() { run --json --command "SELECT group_concat(name,',') AS cols FROM (SELECT name FROM pragma_table_info('$1') ORDER BY name)" 2>&1 | one cols; }
step() { echo; echo "=== $*"; }
die() { echo "ОШИБКА: $*"; exit 1; }
SEED="$(mktemp)"; trap 'rm -f "$SEED"' EXIT
cat > "$SEED" <<'S'
CREATE TABLE IF NOT EXISTS players(id INTEGER PRIMARY KEY, balance INTEGER); INSERT OR IGNORE INTO players VALUES(1,5000),(2,4200);
CREATE TABLE IF NOT EXISTS listings(id INTEGER PRIMARY KEY, x TEXT); INSERT OR IGNORE INTO listings VALUES(1,'old');
CREATE TABLE IF NOT EXISTS transactions(id INTEGER PRIMARY KEY, x TEXT); INSERT OR IGNORE INTO transactions VALUES(1,'t');
CREATE TABLE IF NOT EXISTS bids(id INTEGER PRIMARY KEY, x TEXT); INSERT OR IGNORE INTO bids VALUES(1,'b');
INSERT OR IGNORE INTO ox_players(tg_id,pub,name,balance,created_at) VALUES(501,'u_seedA','Old A',4000,1),(502,'u_seedB','Old B',6000,1);
INSERT OR IGNORE INTO ox_plates(id,owner,c,d,s,sp,tier,region,tags,value,state,minted_at) VALUES('p_old1',501,'AI','4821','KX',NULL,0,1,'[]',20,'owned',1);
INSERT OR IGNORE INTO ox_ledger(tg_id,delta,kind,ref,ts) VALUES(501,5000,'grant','start',1),(502,5000,'grant','start',1);
S
check() { [ "$DRY" = 1 ] && return 0; [ "$1" = "$2" ] && echo "OK: $3" || die "$3 — было '$2', стало '$1'"; }
step "A. стартовая схема v2 (без origin/op) + «живые» данные"; sqlf "$SQLD/legacy-v2-schema.sql"; sqlf "$SEED"
BASE="$(fp)"; echo "отпечаток: $BASE"; C0="$(cols ox_plates)"; echo "ox_plates: $C0"
step "B. migrate-002-import.sql"; sqlf "$SQLD/migrate-002-import.sql"; echo "ox_plates: $(cols ox_plates)"; check "$(fp)" "$BASE" "строки всех таблиц не изменились"
step "C. rollback-002"; sqlf "$SQLD/rollback-002-import.sql"; check "$(cols ox_plates)" "$C0" "колонки как до миграции"; check "$(fp)" "$BASE" "данные целы после отката"
step "D. снова 002, затем 003 дважды (идемпотентность)"; sqlf "$SQLD/migrate-002-import.sql"; sqlf "$SQLD/migrate-003-profile.sql"; sqlf "$SQLD/migrate-003-profile.sql"
check "$(fp)" "$BASE" "данные не изменились после 003"; echo "ox_profile: $(cols ox_profile)"
step "E. json_extract (сортировка /localboard)"
run --command "INSERT OR REPLACE INTO ox_profile(tg_id,pub,name,created_at,updated_at,loc_json,loc_at,loc_public) VALUES(1,'u_t1','T1',1,1,'{\"cap\":5}',1,1),(2,'u_t2','T2',1,1,'{\"cap\":9000000000000}',1,1)" >/dev/null
FIRST="$(run --json --command "SELECT pub FROM ox_profile WHERE loc_public=1 ORDER BY CAST(json_extract(loc_json,'\$.cap') AS INTEGER) DESC LIMIT 1" 2>&1 | one pub)"; check "$FIRST" "u_t2" "u_t2 (больший cap) идёт первым"
step "F. rollback-003"; sqlf "$SQLD/rollback-003-profile.sql"; check "$(fp)" "$BASE" "данные целы после отката 003"
LEFT="$(run --json --command "SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'ox_profile%'" 2>&1 | one n)"; check "$LEFT" "0" "таблица и индексы ox_profile удалены"
step "G. rollback-002 после отката 003 (полный возврат к v2)"; sqlf "$SQLD/rollback-002-import.sql"; check "$(cols ox_plates)" "$C0" "колонки как в v2"; check "$(fp)" "$BASE" "данные целы"
echo; echo "ГОТОВО: все проверки выше должны быть «OK». Сохраните вывод. Затем удалите тестовую базу (см. инструкцию)."
