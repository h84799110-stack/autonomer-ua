-- Лише якщо schema.sql із попередньої версії вже виконано (ox_players без колонки pub).
-- Якщо таблиць ox_* ще немає, цей файл не потрібен.
ALTER TABLE ox_players ADD COLUMN pub TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS ox_players_pub ON ox_players (pub);
-- Порожні pub заповнюються Worker-ом автоматично при наступному запиті гравця.
