/**
 * 画面ごとの回数（POST /kaisu。src/kaisu.mjs）。日・画面・団体ごとの数だけを残すこと。2026-12-23。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 回数を受ける, 古い回数を消す, 数える名前, 一日の受け付け, 一日の合図 } from '../src/kaisu.mjs';
import { D1を作る } from './helpers/d1.mjs';
import { 中継を立てる, 出どころ } from './helpers/chukei.mjs';

const 今 = Date.UTC(2026, 11, 23, 3); // 日本 12/23 12:00・米国太平洋 12/22 19:00
const 日 = 86400000;
const 送る = (env, 体, 時 = 今, 頭 = {}) =>
  回数を受ける(
    new Request('https://chukei.example/kaisu', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '192.0.2.1', ...頭 },
      body: typeof 体 === 'string' ? 体 : JSON.stringify(体),
    }),
    env,
    時
  );
/** 上限を見るための行（画面も団体も空）は除く */
const 行たち = (D1) =>
  D1.生
    .prepare("SELECT * FROM gamen_kaisu WHERE gamen <> '' ORDER BY hi, gamen, dantai")
    .all()
    .map((x) => Object.values(x).join('|'));

test('数える：日・画面・団体ごとに足す', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  await 送る(env, { 団体: 'g1', 数: { 記録: 3, AI: 1 } });
  await 送る(env, { 団体: 'g1', 数: { 記録: 2 } });
  await 送る(env, { 団体: 'g_2-a', 数: { 記録: 1 } });
  assert.deepEqual(行たち(env.KAIZEN_DB), [
    '2026-12-23|AI|g1|1',
    '2026-12-23|記録|g1|5',
    '2026-12-23|記録|g_2-a|1',
  ]);
});

test('数える：日は日本の日付。登録のメールだけは、枠が戻る米国太平洋時間の日付で、団体を付けない', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  await 送る(env, { 数: { 登録のメール: 1 } });
  await 送る(env, { 団体: 'g1', 数: { 登録のメール: 1, 設定: 1 } }, Date.UTC(2026, 11, 22, 15)); // 日本 12/23 0:00・太平洋 12/22 7:00
  await 送る(env, { 団体: 'g1', 数: { 設定: 1 } }, Date.UTC(2026, 11, 22, 14, 59)); // 日本 12/22 23:59
  assert.deepEqual(行たち(env.KAIZEN_DB), [
    '2026-12-22|登録のメール||2',
    '2026-12-22|設定|g1|1',
    '2026-12-23|設定|g1|1',
  ]);
});

test('利用者から届いた物は、日本の日付ごとに回数だけ。団体は付いてきても残さない', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  for (const 名 of ['お問い合わせ', '不具合の報告', '団体の登録', '団体の削除'])
    await 送る(env, { 数: { [名]: 1 } });
  await 送る(env, { 団体: 'g1', 数: { お問い合わせ: 1 } });
  await 送る(env, { 数: { お問い合わせ: 1 } }, 今 + 日);
  assert.deepEqual(行たち(env.KAIZEN_DB), [
    '2026-12-23|お問い合わせ||2',
    '2026-12-23|不具合の報告||1',
    '2026-12-23|団体の削除||1',
    '2026-12-23|団体の登録||1',
    '2026-12-24|お問い合わせ||1',
  ]);
});

test('1 回で書くのは 8 行まで（全部の名前を並べて送られても、書き込みの枠を使い切られない）', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  await 送る(env, { 団体: 'g1', 数: Object.fromEntries(数える名前.map((名) => [名, 1])) });
  assert.equal(行たち(env.KAIZEN_DB).length, 8);
});

test('数えない：壊れた体・大きすぎる体・知らない名前・変な団体・おかしな数。正しいものだけ数える', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  for (const 体 of [
    '',
    '{',
    'null',
    '[]',
    '"x"',
    {},
    { 団体: 'g1' },
    { 団体: 'g1', 数: [1] },
    { 団体: 'g1', 数: { 記録: 0, 履歴: -1, 分析: 1.5, 設定: '3', AI: null } },
    { 団体: 'g1', 数: { 秘密: 1, __proto__: 1, constructor: 1 } },
    { 数: { 記録: 1 } },
    { 団体: 'x'.repeat(65), 数: { 記録: 1 } },
    { 団体: '../g', 数: { 記録: 1 } },
    { 団体: 5, 数: { 記録: 1 } },
    { 団体: 'g1', 数: { 記録: 1 }, 詰め物: 'x'.repeat(1024) },
  ])
    await 送る(env, 体);
  // 受けた回数の行も増えない（だめなものを送り続けられても、書き込みを使わない）
  assert.equal(env.KAIZEN_DB.生.prepare('SELECT COUNT(*) AS n FROM gamen_kaisu').get().n, 0);
  await 送る(env, { 団体: 'g1', 数: { 知らない: 9, 記録: 1 } });
  assert.deepEqual(行たち(env.KAIZEN_DB), ['2026-12-23|記録|g1|1']);
});

test('1 つの数は 200 まで', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  await 送る(env, { 団体: 'g1', 数: { 記録: 999999 } });
  assert.deepEqual(行たち(env.KAIZEN_DB), ['2026-12-23|記録|g1|200']);
});

test('人の印が付いてきても、残るのは 日・画面・団体・回数 だけ', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  await 送る(env, { 団体: 'g1', 数: { 記録: 1 }, uid: 'himitsu', 名前: 'himitsu' }, 今, {
    Authorization: 'Bearer himitsu',
  });
  const 全部 = env.KAIZEN_DB.生.prepare('SELECT * FROM gamen_kaisu').all();
  assert.deepEqual(Object.keys(全部[0]), ['hi', 'gamen', 'dantai', 'n']);
  assert.doesNotMatch(JSON.stringify(全部), /himitsu|192/);
});

test('1 日に受ける回数を超えたら、その日はもう書かない。次の日はまた数える', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  env.KAIZEN_DB.生
    .prepare("INSERT INTO gamen_kaisu VALUES ('2026-12-23', '', '', ?)")
    .run(一日の受け付け - 1);
  await 送る(env, { 団体: 'g1', 数: { 記録: 1 } });
  await 送る(env, { 団体: 'g1', 数: { 記録: 1 } });
  await 送る(env, { 団体: 'g1', 数: { 記録: 1 } }, 今 + 日);
  assert.deepEqual(行たち(env.KAIZEN_DB), ['2026-12-23|記録|g1|1', '2026-12-24|記録|g1|1']);
  assert.equal(
    env.KAIZEN_DB.生.prepare("SELECT n FROM gamen_kaisu WHERE hi = '2026-12-23' AND gamen = ''").get().n,
    一日の受け付け
  );
});

test('片付け：31 日より前の日を消す', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  for (const 前 of [0, 31, 32]) await 送る(env, { 団体: 'g1', 数: { 記録: 1 } }, 今 - 前 * 日);
  await 古い回数を消す(env, 今);
  assert.deepEqual(行たち(env.KAIZEN_DB), ['2026-11-22|記録|g1|1', '2026-12-23|記録|g1|1']);
});

test('POST /kaisu：ログインの証なしで受ける。いつも 204', async () => {
  const 場 = await 中継を立てる();
  const 体 = { 団体: 'g1', 数: { 記録: 1 } };
  const r = await 場.呼ぶ('/kaisu', { 方法: 'POST', 証なし: true, 体 });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 出どころ);
  assert.equal(行たち(場.D1).length, 1);
  // よその頁・出どころの無い呼び出しは数えない
  for (const Origin of ['https://evil.example', '']) {
    const よそ = await 場.呼ぶ('/kaisu', {
      方法: 'POST',
      証なし: true,
      体: { ...体, 団体: 'g2' },
      頭: { Origin },
    });
    assert.equal(よそ.status, 204);
  }
  assert.equal(行たち(場.D1).length, 1);
  場.D1.生.exec('DROP TABLE gamen_kaisu');
  assert.equal((await 場.呼ぶ('/kaisu', { 方法: 'POST', 証なし: true, 体 })).status, 204);
});

test('POST /kaisu：通信元ごとの回数を超えたら、表に触らない', async () => {
  const 数えた = [];
  const RATE_KAISU = { limit: async ({ key }) => (数えた.push(key), { success: 数えた.length <= 1 }) };
  const 場 = await 中継を立てる({ vars: { RATE_KAISU } });
  for (const n of [1, 2]) {
    const r = await 場.呼ぶ('/kaisu', {
      方法: 'POST',
      証なし: true,
      体: { 団体: 'g' + n, 数: { 記録: 1 } },
      頭: { 'CF-Connecting-IP': '192.0.2.1' },
    });
    assert.equal(r.status, 204);
  }
  assert.equal(行たち(場.D1).length, 1);
  assert.deepEqual(数えた, ['192.0.2.1', '192.0.2.1']);
});

test('毎日の片付けで、古い回数も消える', async () => {
  const 場 = await 中継を立てる();
  場.D1.生.exec("INSERT INTO gamen_kaisu VALUES ('2020-01-01', '記録', 'g1', 1)");
  場.定時('17 18 * * *');
  await 場.待つ();
  assert.deepEqual(行たち(場.D1), []);
});

test('数える名前は、アプリのタブと AI・登録のメール・利用者から届いた物', () => {
  assert.deepEqual(数える名前, [
    ...['記録', '履歴', '分析', 'メンバー', '出欠', '設定', 'AI'],
    ...['登録のメール', 'お問い合わせ', '不具合の報告', '団体の登録', '団体の削除'],
  ]);
});

test('画面の回数が 1 日の上限に届いていても、お問い合わせなどの合図は数える。合図にも別の上限がある', async () => {
  const env = { KAIZEN_DB: D1を作る() };
  const 入れる = (団体, n) =>
    env.KAIZEN_DB.生.prepare("INSERT INTO gamen_kaisu VALUES ('2026-12-23', '', ?, ?)").run(団体, n);
  入れる('', 一日の受け付け);
  入れる('*', 一日の合図 - 1);
  await 送る(env, { 団体: 'g1', 数: { 記録: 1 } });
  await 送る(env, { 数: { お問い合わせ: 1 } });
  await 送る(env, { 数: { お問い合わせ: 1 } });
  assert.deepEqual(行たち(env.KAIZEN_DB), ['2026-12-23|お問い合わせ||1']);
});
