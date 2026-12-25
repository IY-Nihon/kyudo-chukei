/**
 * 運営者が決めた設定（D1 の unei_settei。src/unei.mjs）を読むところと、アプリへ渡す印（GET /shirase）。2026-12-23。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 設定を読む, 印を作る, 止めているか, 既定の値, 設定の控えを忘れる } from '../src/unei.mjs';
import { D1を作る, 表の道たち } from './helpers/d1.mjs';
import { 中継を立てる, 本番の設定, 出どころ } from './helpers/chukei.mjs';

const 今 = Date.UTC(2026, 11, 23, 3);
const 分 = 60000;
const 止め無し = { チャット: null, 写真: null, ライブ: null, 登録: null };
const 何もない = {
  読めた: true,
  帯: null,
  止め: 止め無し,
  お知らせ: [],
  順: { チャット: null, 写真: null },
  上限: { 人: null, 団体: null, 有料: null },
  有料を使わない: false,
  相手: { 団体: {}, 人: {} },
};
/** 表に行を置いて、控え無しで読む */
async function 読む(行 = {}, 足す = {}) {
  設定の控えを忘れる();
  const KAIZEN_DB = D1を作る();
  for (const [key, 値] of Object.entries(行))
    KAIZEN_DB.生
      .prepare('INSERT INTO unei_settei (key, value, at) VALUES (?, ?, ?)')
      .run(key, typeof 値 === 'string' ? 値 : JSON.stringify(値), 今 - 分);
  return 設定を読む({ ...本番の設定, KAIZEN_DB, ...足す }, { 今 });
}

test('設定を読む：何も書いていなければ、何も決まっていない', async () => {
  assert.deepEqual(await 読む(), 何もない);
});

test('設定を読む：表が無い・D1 が落ちている・D1 が無いときは、投げずに何も決まっていない形', async () => {
  const 読めない = { ...何もない, 読めた: false };
  for (const KAIZEN_DB of [
    D1を作る(表の道たち.filter((x) => x < '0010')),
    {
      prepare() {
        throw new Error('D1_ERROR');
      },
    },
    undefined,
  ]) {
    設定の控えを忘れる();
    assert.deepEqual(await 設定を読む({ ...本番の設定, KAIZEN_DB }, { 今 }), 読めない);
  }
});

test('設定を読む：前に読めた設定は、D1 が一時落ちても使い続ける（止めたものが勝手に動き出さない）', async () => {
  const env = { ...本番の設定, KAIZEN_DB: D1を作る() };
  設定の控えを忘れる();
  env.KAIZEN_DB.生.exec(`INSERT INTO unei_settei VALUES ('止め', '{"チャット":{"まで":null}}', 1)`);
  await 設定を読む(env, { 今 });
  env.KAIZEN_DB.生.exec('DROP TABLE unei_settei');
  const 後 = await 設定を読む(env, { 今: 今 + 2 * 分 });
  assert.equal(後.読めた, false);
  assert.deepEqual(後.止め.チャット, { まで: null });
});

test('設定を読む：1 つの行が壊れていても、ほかの行は効く', async () => {
  const 出 = await 読む({
    帯: '{こわれた',
    お知らせ: 'null',
    上限: '"300"',
    止め: { チャット: { まで: 今 + 分 } },
  });
  assert.deepEqual(出, { ...何もない, 止め: { ...止め無し, チャット: { まで: 今 + 分 } } });
});

test('設定を読む：止められるのは 4 つ。1 つずつ決まる。形の違うものと、知らないものは捨てる', async () => {
  const 止め = {
    チャット: null,
    写真: { まで: '夜' },
    ライブ: { まで: 今 + 分, ほか: 1 },
    登録: { まで: null },
    記録: { まで: null },
  };
  assert.deepEqual((await 読む({ 止め })).止め, {
    チャット: null,
    写真: { まで: null },
    ライブ: { まで: 今 + 分 },
    登録: { まで: null },
  });
  assert.deepEqual((await 読む({ 止め: { ライブ: true, 登録: 5 } })).止め, 止め無し);
});

test('止め：いま続いているライブも終わらせる印（切る）は、ライブ記録にだけ付く。アプリにも渡す', async () => {
  const 切る = { まで: null, 切る: true };
  const 設定 = await 読む({ 止め: { チャット: 切る, ライブ: { ...切る, まで: 今 + 分 }, 登録: null } });
  assert.deepEqual(設定.止め, {
    ...止め無し,
    チャット: { まで: null },
    ライブ: { まで: 今 + 分, 切る: true },
  });
  assert.deepEqual(印を作る(設定, 今).止め.ライブ, { まで: 今 + 分, 切る: true });
  assert.equal(印を作る(設定, 今 + 分).止め.ライブ, null, '終わりを過ぎたら、切る印も無い');
  for (const 値 of [false, 1, 'true', null])
    assert.deepEqual(
      (await 読む({ 止め: { ライブ: { まで: null, 切る: 値 } } })).止め.ライブ,
      { まで: null },
      String(値)
    );
});

test('設定を読む：帯。文が無ければ出さない。知らない種はお知らせ', async () => {
  const 帯 = { id: 'a', 文: ' 写真の読み取りが遅れています ', 種: '困りごと', まで: 今 + 分 };
  assert.deepEqual((await 読む({ 帯 })).帯, { ...帯, 文: '写真の読み取りが遅れています' });
  assert.deepEqual((await 読む({ 帯: { id: 7, 文: 'x', 種: '？', まで: 'x' } })).帯, {
    id: '7',
    文: 'x',
    種: 'お知らせ',
    まで: null,
  });
  for (const だめ of [{ id: 'a' }, { id: 'a', 文: '  ' }, { id: 'a', 文: 5 }, [], 'x'])
    assert.equal((await 読む({ 帯: だめ })).帯, null, JSON.stringify(だめ));
});

test('設定を読む：順。許していない模型・重なりは捨て、残らなければ決めていない', async () => {
  const 順 = {
    チャット: ['gemini-9', 'gemini-3.6-flash', 'gemini-3.6-flash', 'gemini-3.5-flash'],
    写真: ['gemini-9'],
  };
  assert.deepEqual((await 読む({ 順 })).順, {
    チャット: { 模型: ['gemini-3.6-flash', 'gemini-3.5-flash'], 時: 今 - 分 },
    写真: null,
  });
  assert.deepEqual((await 読む({ 順: { チャット: 'gemini-3.6-flash', 写真: [] } })).順, 何もない.順);
});

test('設定を読む：上限は 1〜100000 の整数だけ', async () => {
  assert.deepEqual((await 読む({ 上限: { 人: 1, 団体: 100000, 有料: 5 } })).上限, {
    人: 1,
    団体: 100000,
    有料: 5,
  });
  for (const だめ of [0, -1, 1.5, '300', 100001, null])
    assert.deepEqual(
      (await 読む({ 上限: { 人: だめ, 団体: だめ, 有料: だめ } })).上限,
      何もない.上限,
      String(だめ)
    );
});

test('設定を読む：有料の鍵を使わない', async () => {
  assert.equal((await 読む({ 有料: { 使わない: true } })).有料を使わない, true);
  assert.equal((await 読む({ 有料: { 使わない: 'x' } })).有料を使わない, false);
});

test('設定を読む：60 秒は D1 を読まない。過ぎたら読む', async () => {
  設定の控えを忘れる();
  const KAIZEN_DB = D1を作る();
  const env = { ...本番の設定, KAIZEN_DB };
  const 読んだ回数 = () => KAIZEN_DB.数え.文たち.filter((x) => /^SELECT/.test(x)).length;
  await 設定を読む(env, { 今 });
  await 設定を読む(env, { 今: 今 + 59000 });
  assert.equal(読んだ回数(), 1);
  await 設定を読む(env, { 今: 今 + 60001 });
  assert.equal(読んだ回数(), 2);
});

test('印：終わりを過ぎた帯と止めは出さない。終わりが無ければ出し続ける', async () => {
  const 帯 = { id: 'a', 文: 'x', 種: '困りごと', まで: 今 + 分 };
  const 設定 = await 読む({ 帯, 止め: { チャット: { まで: 今 + 分 }, 写真: { まで: 今 + 2 * 分 } } });
  assert.deepEqual(印を作る(設定, 今), { 今, 帯, 止め: 設定.止め, お知らせ: [] });
  const 後 = 今 + 分;
  assert.deepEqual(印を作る(設定, 後), {
    今: 後,
    帯: null,
    止め: { ...止め無し, 写真: { まで: 今 + 2 * 分 } },
    お知らせ: [],
  });
  assert.deepEqual(印を作る(設定, 今 + 2 * 分).止め, 止め無し);
  assert.deepEqual(止めているか(設定, 'チャット', 今), { まで: 今 + 分 });
  assert.equal(止めているか(設定, 'チャット', 後), null);
  const 消すまで = await 読む({
    帯: { ...帯, まで: null },
    止め: { 写真: { まで: null }, ライブ: { まで: null }, 登録: { まで: 今 + 分 } },
  });
  assert.deepEqual(印を作る(消すまで, 今 + 400 * 24 * 60 * 分), {
    今: 今 + 400 * 24 * 60 * 分,
    帯: { ...帯, まで: null },
    止め: { ...止め無し, 写真: { まで: null }, ライブ: { まで: null } },
    お知らせ: [],
  });
});

test('印：お知らせは新しい 5 つ。形の違うものは飛ばす', async () => {
  const 一つ = (n) => ({ id: 'n' + n, at: 今 - n * 分, 題: '題' + n, 点: ['点' + n] });
  const お知らせ = [
    一つ(3),
    null,
    { id: 'x', at: 'きょう', 題: '題', 点: [] },
    { id: 'y', at: 今, 題: '', 点: ['点'] },
    { ...一つ(1), 点: ['点1', 5, '', '点2'], ほか: 'x' },
    一つ(2),
    一つ(4),
    一つ(5),
    一つ(6),
  ];
  const 出 = 印を作る(await 読む({ お知らせ }), 今).お知らせ;
  assert.deepEqual(
    出.map((x) => x.id),
    ['n1', 'n2', 'n3', 'n4', 'n5']
  );
  assert.deepEqual(出[0], { id: 'n1', at: 今 - 分, 題: '題1', 点: ['点1', '点2'] });
});

test('既定の行：wrangler.toml の値と違うときだけ書く。鍵の字は入らない', async () => {
  設定の控えを忘れる();
  const KAIZEN_DB = D1を作る();
  const env = {
    ...本番の設定,
    GEMINI_API_KEY: 'free0',
    GEMINI_API_KEYS: 'free1,free2',
    GEMINI_PAID_KEYS: 'paid1',
    KAIZEN_DB,
  };
  const 書いた = () => KAIZEN_DB.数え.文たち.filter((x) => /^INSERT/.test(x)).length;
  await 設定を読む(env, { 今 });
  await 設定を読む(env, { 今: 今 + 2 * 分 });
  assert.equal(書いた(), 1);
  const 行 = KAIZEN_DB.生.prepare("SELECT value, at FROM unei_settei WHERE key = '既定'").get();
  assert.deepEqual(JSON.parse(行.value), 既定の値(env));
  assert.equal(行.at, 今);
  assert.doesNotMatch(行.value, /free|paid/);
  assert.deepEqual(既定の値(env), {
    模型: 本番の設定.ALLOWED_MODELS.split(','),
    チャット: 本番の設定.MODEL_CHAIN_STREAM.split(','),
    写真: ['gemini-4-helium', 'gemini-3.6-flash', 'gemini-3.8-flash'],
    人: 300,
    団体: 1000,
    鍵: 3,
    有料: 1,
    有料の模型: ['gemini-4-helium', 'gemini-helium'],
    同時: { チャット: 本番の設定.CHAT_DOUJI.split(','), 写真: 本番の設定.SHASHIN_DOUJI.split(',') },
    最後の有料: { チャット: 本番の設定.CHAT_PAID_MODEL, 写真: 本番の設定.SHASHIN_PAID_MODEL },
    有料の上限: 30,
  });
  const 写真は順に = 既定の値({ ...env, SHASHIN_DOUJI: undefined, SHASHIN_PAID_MODEL: undefined });
  assert.deepEqual([写真は順に.同時.写真, 写真は順に.最後の有料.写真], [[], '']);
  const 同時に聞く = 既定の値({
    ...env,
    CHAT_DOUJI: 'a, b',
    CHAT_PAID_MODEL: ' c ',
    CHAT_PAID_DAILY: '7',
    SHASHIN_DOUJI: 'd,e',
    SHASHIN_PAID_MODEL: 'f',
  });
  assert.deepEqual(
    [同時に聞く.同時, 同時に聞く.最後の有料, 同時に聞く.有料の上限],
    [{ チャット: ['a', 'b'], 写真: ['d', 'e'] }, { チャット: 'c', 写真: 'f' }, 7]
  );
  // 配り替えの間は、前の版の実体も自分の値を書く。すぐには書き直さない（書き合いにしない）
  KAIZEN_DB.生.exec("UPDATE unei_settei SET value = '{}' WHERE key = '既定'");
  await 設定を読む(env, { 今: 今 + 4 * 分 });
  assert.equal(書いた(), 1);
  // 配り直して値が替わったら、書き直す
  env.DAILY_PERSON = '200';
  await 設定を読む(env, { 今: 今 + 20 * 分 });
  assert.equal(
    JSON.parse(KAIZEN_DB.生.prepare("SELECT value FROM unei_settei WHERE key = '既定'").get().value).人,
    200
  );
});

test('GET /shirase：証が無くても返る。1 分だけ控えてよい', async () => {
  const 場 = await 中継を立てる();
  場.決める('帯', { id: 'a', 文: 'こんにちは', 種: 'お知らせ', まで: null });
  場.決める('有料', { 使わない: true });
  場.決める('止め', { ライブ: { まで: null } });
  const r = await 場.呼ぶ('/shirase', { 証なし: true });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Cache-Control'), 'max-age=60');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 出どころ);
  const { 今: 時, ...中 } = await r.json();
  assert.ok(Math.abs(時 - Date.now()) < 5000);
  // 帯・止め・お知らせだけ。上限や順は外へ出さない
  assert.deepEqual(中, {
    帯: { id: 'a', 文: 'こんにちは', 種: 'お知らせ', まで: null },
    止め: { ...止め無し, ライブ: { まで: null } },
    お知らせ: [],
  });
  const よそ = await 場.呼ぶ('/shirase', { 証なし: true, 頭: { Origin: 'https://evil.example' } });
  assert.equal(よそ.headers.get('Access-Control-Allow-Origin'), null);
});

test('GET /shirase：D1 が読めなければ 503（アプリは前の印のまま動く）', async () => {
  const 場 = await 中継を立てる({ 移す: 表の道たち.filter((x) => x < '0010') });
  const r = await 場.呼ぶ('/shirase', { 証なし: true });
  assert.equal(r.status, 503);
  assert.equal(r.headers.get('Cache-Control'), null);
});
