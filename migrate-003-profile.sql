-- Окрема міграція: нова таблиця ox_profile (профіль Telegram-гравця, серверна онлайн-статистика, НЕперевірений знімок локальної гри).
-- Лише CREATE ... IF NOT EXISTS: повторний запуск безпечний. Жодна існуюча таблиця не змінюється
-- (players/listings/transactions/bids та ox_players/ox_plates/ox_listings/ox_bids/ox_ledger/ox_inbox не чіпаються).
-- Виконувати тільки після окремого погодження і після резервної копії.
CREATE TABLE IF NOT EXISTS ox_profile (
  tg_id      INTEGER PRIMARY KEY,                 -- той самий ключ, що й ox_players.tg_id (без зовнішнього ключа)
  pub        TEXT    NOT NULL,                    -- публічний id (u_…), копія з ox_players.pub
  name       TEXT    NOT NULL DEFAULT '',
  username   TEXT,                                -- приватне: назовні не віддається
  lang       TEXT,                                -- приватне: назовні не віддається
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  st_json    TEXT,                                -- знімок онлайн-статистики; рахує СЕРВЕР з ox_* (клієнт його не задає)
  st_at      INTEGER,
  loc_json   TEXT,                                -- НЕперевірений знімок локальної гри від клієнта; ні на що не впливає
  loc_at     INTEGER,
  loc_public INTEGER NOT NULL DEFAULT 0 CHECK (loc_public IN (0,1))
);
CREATE UNIQUE INDEX IF NOT EXISTS ox_profile_pub ON ox_profile (pub);
CREATE INDEX IF NOT EXISTS ox_profile_loc ON ox_profile (loc_public, loc_at);
