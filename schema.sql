-- Онлайн-економіка «Автономер UA». Тільки НОВІ таблиці з префіксом ox_.
-- Існуючі таблиці players / listings / transactions / bids цей файл не чіпає.
-- Запуск: wrangler d1 execute <ім'я_бази> --remote --file=schema.sql

CREATE TABLE IF NOT EXISTS ox_players (
  tg_id        INTEGER PRIMARY KEY,
  pub          TEXT,
  name         TEXT    NOT NULL DEFAULT '',
  balance      INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  created_at   INTEGER NOT NULL,
  buys         INTEGER NOT NULL DEFAULT 0,
  sells        INTEGER NOT NULL DEFAULT 0,
  vol_bought   INTEGER NOT NULL DEFAULT 0,
  vol_sold     INTEGER NOT NULL DEFAULT 0,
  auctions_won INTEGER NOT NULL DEFAULT 0,
  mints        INTEGER NOT NULL DEFAULT 0,
  last_seen    INTEGER NOT NULL DEFAULT 0
);

-- Публічний ідентифікатор для рейтингу і профілів. Справжній Telegram ID назовні не віддається.
CREATE UNIQUE INDEX IF NOT EXISTS ox_players_pub ON ox_players (pub);

CREATE TABLE IF NOT EXISTS ox_plates (
  id         TEXT PRIMARY KEY,
  owner      INTEGER NOT NULL,
  c          TEXT NOT NULL,
  d          TEXT NOT NULL,
  s          TEXT NOT NULL,
  sp         TEXT,
  tier       INTEGER NOT NULL,
  region     INTEGER NOT NULL,
  tags       TEXT NOT NULL DEFAULT '[]',
  value      INTEGER NOT NULL,
  state      TEXT NOT NULL DEFAULT 'owned' CHECK (state IN ('owned','listed')),
  origin     TEXT NOT NULL DEFAULT 'mint',   -- 'mint' (створив сервер) або 'import' (перенесено з локального гаража)
  op         TEXT,                          -- ключ ідемпотентності переносу від клієнта
  ltoken     TEXT,
  minted_at  INTEGER NOT NULL
);
-- Двох однакових номерів в онлайн-світі не існує.
CREATE UNIQUE INDEX IF NOT EXISTS ox_plates_combo ON ox_plates (c, d, s, COALESCE(sp, ''));
CREATE INDEX IF NOT EXISTS ox_plates_owner ON ox_plates (owner);
CREATE UNIQUE INDEX IF NOT EXISTS ox_plates_op ON ox_plates (owner, op) WHERE op IS NOT NULL;
CREATE INDEX IF NOT EXISTS ox_plates_import ON ox_plates (owner, origin, minted_at);

CREATE TABLE IF NOT EXISTS ox_listings (
  id        TEXT PRIMARY KEY,
  plate_id  TEXT NOT NULL,
  seller    INTEGER NOT NULL,
  kind      TEXT NOT NULL CHECK (kind IN ('fixed','auction')),
  price     INTEGER NOT NULL CHECK (price >= 1),
  bid       INTEGER NOT NULL DEFAULT 0,
  bidder    INTEGER,
  bids      INTEGER NOT NULL DEFAULT 0,
  pbid      INTEGER NOT NULL DEFAULT 0,
  pbidder   INTEGER,
  ends      INTEGER NOT NULL DEFAULT 0,
  status    TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','sold','cancelled','expired')),
  buyer     INTEGER,
  final     INTEGER NOT NULL DEFAULT 0,
  token     TEXT,
  created   INTEGER NOT NULL,
  closed    INTEGER NOT NULL DEFAULT 0
);
-- Один номер не може бути одночасно в двох відкритих лотах.
CREATE UNIQUE INDEX IF NOT EXISTS ox_listings_open_plate ON ox_listings (plate_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS ox_listings_open ON ox_listings (status, ends);

CREATE TABLE IF NOT EXISTS ox_bids (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id TEXT NOT NULL,
  bidder     INTEGER NOT NULL,
  amount     INTEGER NOT NULL,
  ts         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ox_bids_listing ON ox_bids (listing_id);

-- Журнал усіх змін балансу. UNIQUE не дає записати одну операцію двічі.
CREATE TABLE IF NOT EXISTS ox_ledger (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_id  INTEGER NOT NULL,
  delta  INTEGER NOT NULL,
  kind   TEXT NOT NULL,
  ref    TEXT NOT NULL,
  ts     INTEGER NOT NULL,
  UNIQUE (tg_id, kind, ref)
);

-- Вхідні: повернення ставок (claimable=1, потрібно забрати) і повідомлення про угоди (claimed=1).
CREATE TABLE IF NOT EXISTS ox_inbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  tg_id       INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  amount      INTEGER NOT NULL DEFAULT 0,
  plate_id    TEXT,
  ref         TEXT NOT NULL,
  claimable   INTEGER NOT NULL DEFAULT 0,
  claimed     INTEGER NOT NULL DEFAULT 0,
  claim_token TEXT,
  ts          INTEGER NOT NULL,
  UNIQUE (tg_id, kind, ref)
);
CREATE INDEX IF NOT EXISTS ox_inbox_user ON ox_inbox (tg_id, claimed, id);

-- Профіль гравця, серверна онлайн-статистика та НЕперевірений знімок локальної гри (migrate-003-profile.sql).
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
