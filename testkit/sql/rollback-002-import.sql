-- ВІДКАТ migrate-002-import.sql. Виконувати лише після окремого погодження і ПІСЛЯ резервної копії.
-- Порядок: 1) повернути попередню версію Worker (ox.js без /import), 2) виконати цей файл.
-- Що зберігається: усі номери (також імпортовані), баланси, лоти, журнал (рядки kind='import' лишаються).
-- Що втрачається: лише позначки origin ('mint'/'import') і ключі op (метадані про походження номера).
-- Інші таблиці (players, listings, transactions, bids та решта ox_*) цей файл не чіпає.
DROP INDEX IF EXISTS ox_plates_op;
DROP INDEX IF EXISTS ox_plates_import;
ALTER TABLE ox_plates DROP COLUMN op;
ALTER TABLE ox_plates DROP COLUMN origin;
