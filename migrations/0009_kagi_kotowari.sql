-- 断られた鍵（403・401・402・鍵が無効の 400）。何番目の鍵かだけを残す（鍵そのもの・企画の番号は残さない。2026-12-24）
CREATE TABLE IF NOT EXISTS kagi_kotowari (
  n INTEGER PRIMARY KEY,   -- GEMINI_API_KEYS の何番目か（1 から）
  status INTEGER NOT NULL,
  reason TEXT NOT NULL,    -- Google の訳（鍵と長い数字は伏せる）
  at INTEGER NOT NULL      -- 最後に断られた時刻（ミリ秒）
);
