-- Лише якщо schema.sql попередньої версії вже виконано на D1 (ox_plates без origin/op).
-- Виконувати тільки після окремого погодження. Старі таблиці players/listings/transactions/bids не чіпаються.
ALTER TABLE ox_plates ADD COLUMN origin TEXT NOT NULL DEFAULT 'mint';
ALTER TABLE ox_plates ADD COLUMN op TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ox_plates_op ON ox_plates (owner, op) WHERE op IS NOT NULL;
CREATE INDEX IF NOT EXISTS ox_plates_import ON ox_plates (owner, origin, minted_at);
