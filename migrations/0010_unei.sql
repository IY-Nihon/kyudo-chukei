-- 2026-12-23（src/unei.mjs）運営者が決める設定。配らずに変えられるよう、ここに置いて中継が 60 秒ごとに読む。
-- key … 帯・止め・お知らせ・順・上限・有料（運営者が書く）と、既定（中継が wrangler.toml の値を書く。鍵そのものは書かない）
CREATE TABLE IF NOT EXISTS unei_settei (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,        -- JSON
  at INTEGER NOT NULL         -- 変えた時刻（ミリ秒）
);
-- 画面ごとの回数（src/kaisu.mjs）。日・画面の名前・団体ごとの数だけ。人は置かない。31 日で消す。
-- gamen も dantai も空の行は、その日に受けた回数（1 日の上限を見るため）
CREATE TABLE IF NOT EXISTS gamen_kaisu (
  hi TEXT NOT NULL,           -- 日本の日付（登録のメールだけは米国太平洋時間の日付）
  gamen TEXT NOT NULL,
  dantai TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (hi, gamen, dantai)
) WITHOUT ROWID;
-- どの鍵で答えたか・どの鍵が断られたか（鍵の番号だけ。1〜 と、有料は 有1〜）
ALTER TABLE chukei_calls ADD COLUMN kagi TEXT NOT NULL DEFAULT '';
ALTER TABLE chukei_calls ADD COLUMN kotowari TEXT NOT NULL DEFAULT '';
