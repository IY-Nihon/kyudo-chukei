/**
 * D1 の代わり（node:sqlite に migrations を流したもの）。本物の SQL を動かすので、文の書き間違いや表の食い違いも検査で落ちる。
 * 数え.問い … 1 文で 1 回・batch() はまとめて 1 回。数え.文たち … 流した文
 */
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';

const 置き場 = new URL('../../migrations/', import.meta.url);
export const 表の道たち = readdirSync(置き場)
  .filter((x) => x.endsWith('.sql'))
  .sort();

/** @param {string[]} [道たち] 流す migrations（既定は全部） */
export function D1を作る(道たち = 表の道たち) {
  const 生 = new DatabaseSync(':memory:');
  for (const 道 of 道たち) 生.exec(readFileSync(new URL(道, 置き場), 'utf8'));
  const 数え = { 問い: 0, 文たち: [] };
  const 走らせる = (文, 値) => {
    const 支度 = 生.prepare(文);
    const 直した = 値.map((v) => (v === undefined ? null : typeof v === 'boolean' ? Number(v) : v));
    // 行を返す文（SELECT・RETURNING）と、返さない文を分ける
    if (支度.columns().length) {
      const results = 支度.all(...直した).map((x) => ({ ...x }));
      return { success: true, results, meta: { changes: results.length } };
    }
    const r = 支度.run(...直した);
    return {
      success: true,
      results: [],
      meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
    };
  };
  const 文を作る = (文, 値 = []) => {
    const 数える = () => {
      数え.問い++;
      数え.文たち.push(文);
    };
    return {
      文,
      値,
      bind: (...v) => 文を作る(文, v),
      async first(欄) {
        数える();
        const 行 = 走らせる(文, 値).results[0] ?? null;
        return 欄 && 行 ? (行[欄] ?? null) : 行;
      },
      async all() {
        数える();
        return 走らせる(文, 値);
      },
      async run() {
        数える();
        return 走らせる(文, 値);
      },
    };
  };
  return {
    生,
    数え,
    prepare: (文) => 文を作る(文),
    async batch(たち) {
      数え.問い++;
      for (const x of たち) 数え.文たち.push(x.文);
      生.exec('BEGIN');
      try {
        const 出 = たち.map((x) => 走らせる(x.文, x.値));
        生.exec('COMMIT');
        return 出;
      } catch (e) {
        生.exec('ROLLBACK');
        throw e;
      }
    },
  };
}
