/**
 * 運営者が決めた設定が、AI の呼び出しに効くこと：止める・試す順・1 日の上限・有料の鍵（src/unei.mjs・src/hontai.mjs）。2026-12-23。
 * どれも中継の入口（fetch・scheduled）から通す。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 中継を立てる, 本番の設定, 同時に聞く形, 写真も同時に聞く形, 答え, 断り } from './helpers/chukei.mjs';

const 分 = 60000;
const 時間 = 60 * 分;
const 模型たち = (場) => 場.送った.map((x) => x.模型);
/** どの模型も「無い」と断らせて、試した順をぜんぶ見る（404 は待たずに次の模型へ移る） */
const 全部だめ = () => 断り(404, 'not found');
const 呼んだ行 = (場) => 場.D1.生.prepare('SELECT COUNT(*) AS n FROM chukei_calls').get().n;

test('チャットを止める：Gemini へ送らずに 503。目印と終わりが付く。写真の読み取りは通る', async () => {
  const 場 = await 中継を立てる();
  const まで = Date.now() + 時間;
  場.決める('止め', { チャット: { まで }, 写真: null });
  const r = await 場.チャット();
  assert.equal(r.status, 503);
  const { error } = await r.json();
  assert.match(error.message, /運営の都合で止めています/); // 新しいアプリが見分ける字
  assert.match(error.message, /締め切り/); // 前のアプリが、待って送り直さない字
  assert.deepEqual([error.code, error.status, error.印, error.まで], [503, 'UNAVAILABLE', '止め', まで]);
  await 場.待つ();
  assert.equal(場.送った.length, 0);
  assert.equal(呼んだ行(場), 0, '止めたことを、AI の失敗として記録に残さない');
  assert.equal((await 場.写真()).status, 200);
});

// JSON としては同じ意味でも、書き方を変えると写真の頼みに見え、チャットの止めと有料の 1 日の回数を抜けられた（2027-01-01）
const 書き方を変えたチャット = {
  '項目の名のあとに空白': '{"systemInstruction" : {"parts":[{"text":"弓道"}]},"contents":[{"role":"user","parts":[{"text":"x"}]}]}',
  字を逃がす: '{"system\\u0049nstruction":{"parts":[{"text":"弓道"}]},"contents":[{"role":"user","parts":[{"text":"x"}]}]}',
  下線の名: '{"system_instruction":{"parts":[{"text":"弓道"}]},"contents":[{"role":"user","parts":[{"text":"x"}]}]}',
};
for (const [名, 体] of Object.entries(書き方を変えたチャット)) {
  const 聞く = (場, 種 = 'streamGenerateContent') =>
    場.呼ぶ(`/v1beta/models/gemini-3.6-flash:${種}`, {
      方法: 'POST',
      頭: { 'Content-Type': 'application/json', 'X-Kyudo-Group': 'g1' },
      体,
    });
  test(`チャットを止める：書き方を変えても（${名}）止まり、写真の止めには掛からない`, async () => {
    const 場 = await 中継を立てる();
    場.決める('止め', { チャット: { まで: null }, 写真: null });
    assert.equal((await 聞く(場)).status, 503);
    assert.equal((await 聞く(場, 'generateContent')).status, 503, '流し読みでない頼みも');
    assert.equal(場.送った.length, 0);
    const 写真だけ = await 中継を立てる();
    写真だけ.決める('止め', { チャット: null, 写真: { まで: null } });
    assert.equal((await 聞く(写真だけ)).status, 200);
  });
  test(`有料の 1 日の回数：書き方を変えても（${名}）数える`, async () => {
    const 場 = await 中継を立てる({
      vars: { ...同時に聞く形, ...写真も同時に聞く形 },
      上流: ({ 鍵, 種 }) => (鍵 === 'paid1' ? 答え(種) : 断り(429, 'quota')),
    });
    場.決める('上限', { 有料: 1 });
    assert.equal((await 聞く(場)).status, 200);
    assert.notEqual((await 聞く(場)).status, 200, '2 回目は有料の鍵で答えない');
    assert.equal(場.送った.filter((x) => x.鍵 === 'paid1').length, 1);
  });
}

test('写真を止める：生成・判定・指示文の無い流し読みを断る。チャットは通る', async () => {
  const 場 = await 中継を立てる();
  場.決める('止め', { チャット: null, 写真: { まで: null } });
  for (const r of [await 場.写真(), await 場.写真({ 流して: true }), await 場.判定()]) {
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error.まで, null);
  }
  assert.equal(場.送った.length, 0);
  assert.equal((await 場.チャット()).status, 200);
});

test('ライブ記録と新しい登録を止めても、AI は止まらない', async () => {
  const 場 = await 中継を立てる();
  場.決める('止め', { ライブ: { まで: null }, 登録: { まで: null } });
  assert.equal((await 場.チャット()).status, 200);
  assert.equal((await 場.写真()).status, 200);
});

test('止めの終わりを過ぎたら通る', async () => {
  const 場 = await 中継を立てる();
  場.決める('止め', { チャット: { まで: Date.now() - 1 }, 写真: { まで: Date.now() - 1 } });
  assert.equal((await 場.チャット()).status, 200);
  assert.equal((await 場.写真()).status, 200);
});

test('止めていても、通してはいけない人には止めの話をしない', async () => {
  const 場 = await 中継を立てる();
  場.決める('止め', { チャット: { まで: null } });
  const r = await 場.呼ぶ('/v1beta/models/gemini-3.6-flash:streamGenerateContent', {
    方法: 'POST',
    体: {},
    証なし: true,
  });
  assert.equal(r.status, 401);
});

test('決めていなければ、試す順は wrangler.toml のまま', async () => {
  const チャット = await 中継を立てる({ 上流: 全部だめ });
  await チャット.チャット();
  assert.deepEqual(模型たち(チャット), 本番の設定.MODEL_CHAIN_STREAM.split(','));
  const 写真 = await 中継を立てる({ 上流: 全部だめ });
  await 写真.写真();
  assert.deepEqual(模型たち(写真), [本番の設定.MODEL_CHAIN_FIRST, ...本番の設定.MODEL_CHAIN.split(',')]);
});

test('決めた順：先頭から試し、だめなら次へ。ほかの模型は試さない', async () => {
  const 順 = {
    チャット: ['gemini-3.8-flash', 'gemini-2.5-flash'],
    写真: ['gemini-3.8-flash', 'gemini-4-helium'],
  };
  const チャット = await 中継を立てる({ 上流: 全部だめ });
  チャット.決める('順', 順);
  await チャット.チャット();
  assert.deepEqual(模型たち(チャット), 順.チャット);
  const 写真 = await 中継を立てる({ 上流: 全部だめ });
  写真.決める('順', 順);
  await 写真.写真();
  assert.deepEqual(模型たち(写真), 順.写真);
});

/** 10 分前に 3.6 が答え、3.8 は打ち切られていた */
function 前の様子(場, 種) {
  const 前 = Date.now() - 10 * 分;
  場.D1.生
    .prepare('INSERT INTO chukei_calls (at, project, kind, used, status) VALUES (?, ?, ?, ?, 200)')
    .run(前, 'kyudoscoremanager', 種, 'gemini-3.6-flash');
  場.D1.生.prepare('INSERT INTO mokei_osoi VALUES (?, ?, ?)').run(種, 'gemini-3.8-flash', 前);
}

test('決めた順（チャット）：変える前の「直近に答えた・打ち切った」は忘れ、変えたあとのものは効く', async () => {
  const 順 = { チャット: ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.6-flash'] };
  const 変えたばかり = await 中継を立てる({ 上流: 全部だめ });
  前の様子(変えたばかり, '流し読み');
  変えたばかり.決める('順', 順);
  await 変えたばかり.チャット();
  assert.deepEqual(模型たち(変えたばかり), 順.チャット);

  const 前に変えた = await 中継を立てる({ 上流: 全部だめ });
  前の様子(前に変えた, '流し読み');
  前に変えた.決める('順', 順, Date.now() - 時間);
  await 前に変えた.チャット();
  assert.deepEqual(模型たち(前に変えた), ['gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.8-flash']);
});

test('決めた順（写真）：1 番目はいつも最初。残りは、直近に答えた模型から', async () => {
  const 場 = await 中継を立てる({ 上流: 全部だめ });
  前の様子(場, '生成');
  場.決める('順', { 写真: ['gemini-3.8-flash', 'gemini-4-helium', 'gemini-3.6-flash'] }, Date.now() - 時間);
  await 場.写真();
  assert.deepEqual(模型たち(場), ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-helium']);
});

test('決めた順：連鎖に無い模型の名指しと X-Kyudo-No-Chain は、その模型だけ', async () => {
  const 順 = {
    チャット: ['gemini-3.8-flash', 'gemini-2.5-flash'],
    写真: ['gemini-3.8-flash', 'gemini-2.5-flash'],
  };
  const 場 = await 中継を立てる({ 上流: 全部だめ });
  場.決める('順', 順);
  await 場.チャット({ 模型: 'gemini-2.5-flash' });
  await 場.写真({ 頭: { 'X-Kyudo-No-Chain': '1' } });
  assert.deepEqual(模型たち(場), ['gemini-2.5-flash', 'gemini-3.6-flash']);
});

test('決めた順：いつもの順に無い模型だけを選んでも、アプリの頼みはその順で通る', async () => {
  const 場 = await 中継を立てる();
  場.決める('順', { チャット: ['gemini-2.5-flash'] });
  assert.equal((await 場.チャット()).status, 200);
  assert.deepEqual(模型たち(場), ['gemini-2.5-flash']);
});

test('上限：1 人の上限を 2 にすると、3 回目は 1 日の上限の 429', async () => {
  const 場 = await 中継を立てる();
  場.決める('上限', { 人: 2 });
  assert.equal((await 場.チャット()).status, 200);
  assert.equal((await 場.チャット()).status, 200);
  const r = await 場.チャット();
  assert.equal(r.status, 429);
  assert.match((await r.json()).error.message, /人。PerDayPerProject/);
  assert.equal(場.送った.length, 2);
});

test('上限：1 団体の上限も変えられる', async () => {
  const 場 = await 中継を立てる();
  場.決める('上限', { 団体: 1 });
  assert.equal((await 場.写真()).status, 200);
  assert.match((await (await 場.写真()).json()).error.message, /団体。PerDayPerProject/);
});

test('有料の鍵を使わない：helium も無料の鍵だけで試し、次の模型へ移る', async () => {
  const 上流 = ({ 模型, 種 }) => (模型 === 'gemini-4-helium' ? 断り(429, 'quota') : 答え(種));
  const heliumの鍵 = (場) =>
    場.送った
      .filter((x) => x.模型 === 'gemini-4-helium')
      .map((x) => x.鍵)
      .sort();
  const いつも = await 中継を立てる({ 上流 });
  await いつも.写真();
  assert.deepEqual(heliumの鍵(いつも), ['free1', 'free2', 'free3', 'paid1']);
  const 使わない = await 中継を立てる({ 上流 });
  使わない.決める('有料', { 使わない: true });
  assert.equal((await 使わない.写真()).status, 200);
  assert.deepEqual(heliumの鍵(使わない), ['free1', 'free2', 'free3']);
  assert.equal(使わない.送った.at(-1).模型, 'gemini-3.6-flash');
});

test('見回り：決めた順の 1 番目を試す', async () => {
  const 場 = await 中継を立てる();
  場.決める('順', { チャット: ['gemini-3.8-flash', 'gemini-3.6-flash'] });
  場.定時('7 * * * *');
  await 場.待つ();
  assert.deepEqual(模型たち(場), ['gemini-3.8-flash']);
});

const 上限切れ = () => 断り(429, 'quota');

test('2 つ同時に聞く形：止めれば送らない', async () => {
  const 場 = await 中継を立てる({ vars: 同時に聞く形 });
  場.決める('止め', { チャット: { まで: null } });
  assert.equal((await 場.チャット()).status, 503);
  assert.equal(場.送った.length, 0);
});

test('2 つ同時に聞く形：決めた順があれば、その上から 2 つに聞く。1 つだけなら 1 つに', async () => {
  const 聞いた = async (チャット) => {
    const 場 = await 中継を立てる({ vars: 同時に聞く形, 上流: 全部だめ });
    if (チャット) 場.決める('順', { チャット });
    await 場.チャット();
    return 模型たち(場).sort();
  };
  assert.deepEqual(await 聞いた(null), ['gemini-3.6-flash', 'gemini-4-hydrogen']);
  assert.deepEqual(await 聞いた(['gemini-4-helium', 'gemini-3.8-flash', 'gemini-3.6-flash']), [
    'gemini-3.8-flash',
    'gemini-4-helium',
  ]);
  assert.deepEqual(await 聞いた(['gemini-3.8-flash']), ['gemini-3.8-flash']);
});

test('2 つ同時に聞く形：有料の鍵を使わないと決めたら、無料の鍵が全部だめでも有料の鍵で聞かない', async () => {
  const 有料で = async (使わない) => {
    const 場 = await 中継を立てる({ vars: 同時に聞く形, 上流: 上限切れ });
    if (使わない) 場.決める('有料', { 使わない });
    await 場.チャット();
    return 場.送った.filter((x) => x.鍵 === 'paid1').map((x) => x.模型);
  };
  assert.deepEqual(await 有料で(false), ['gemini-4-helium']);
  assert.deepEqual(await 有料で(true), []);
});

test('2 つ同時に聞く形：チャットで有料の鍵を使う 1 日の回数も変えられる', async () => {
  const 使った回数 = async (有料) => {
    const 場 = await 中継を立てる({
      vars: 同時に聞く形,
      上流: ({ 鍵, 種 }) => (鍵 === 'paid1' ? 答え(種) : 断り(429, 'quota')),
    });
    if (有料) 場.決める('上限', { 有料 });
    for (let i = 0; i < 3; i++) await 場.チャット();
    return 場.送った.filter((x) => x.鍵 === 'paid1').length;
  };
  assert.equal(await 使った回数(null), 3, 'いつもは 30 回まで');
  assert.equal(await 使った回数(2), 2);
});

test('写真も 2 つ同時に聞く形：止める・決めた順・有料の鍵を使わない が効く。有料は、1 日の回数で断らない', async () => {
  const 聞いた = async (key, 値, 上流 = 全部だめ) => {
    const 場 = await 中継を立てる({ vars: 写真も同時に聞く形, 上流 });
    if (key) 場.決める(key, 値);
    const r = await 場.写真();
    return { 場, 状態: r.status, 有料: 場.送った.filter((x) => x.鍵 === 'paid1').map((x) => x.模型) };
  };
  const 順なし = await 聞いた();
  assert.deepEqual(模型たち(順なし.場).sort(), ['gemini-3.6-flash', 'gemini-4-helium']);
  const 止めた = await 聞いた('止め', { 写真: { まで: null } });
  assert.deepEqual([止めた.状態, 止めた.場.送った], [503, []]);
  const 決めた = await 聞いた('順', { 写真: ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-helium'] });
  assert.deepEqual(模型たち(決めた.場).sort(), ['gemini-3.6-flash', 'gemini-3.8-flash']);
  assert.deepEqual((await 聞いた('上限', { 有料: 1 }, 上限切れ)).有料, ['gemini-4-helium']);
  assert.deepEqual((await 聞いた('有料', { 使わない: true }, 上限切れ)).有料, []);
  // 写真の有料は、チャットの 1 日の回数に数えない・その回数で断らない
  const 場 = await 中継を立てる({
    vars: 写真も同時に聞く形,
    上流: ({ 鍵, 種 }) => (鍵 === 'paid1' ? 答え(種) : 断り(429, 'quota')),
  });
  場.決める('上限', { 有料: 1 });
  for (let i = 0; i < 2; i++) assert.equal((await 場.写真()).status, 200);
});

test('決めた順（チャット）：有料の鍵で使う模型を足しても、有料の鍵では聞かない（この道は 1 日の回数を数えない）', async () => {
  const 場 = await 中継を立てる({ 上流: 上限切れ });
  場.決める('順', { チャット: ['gemini-4-helium', 'gemini-3.6-flash'], 写真: ['gemini-4-helium'] });
  const heliumの鍵 = () => 場.送った.filter((x) => x.模型 === 'gemini-4-helium').map((x) => x.鍵);
  await 場.チャット();
  assert.deepEqual(heliumの鍵().sort(), ['free1', 'free2', 'free3']);
  await 場.写真();
  assert.ok(heliumの鍵().includes('paid1'), '写真は今までどおり');
  // 模型を名指しする見出しでも同じ（前は有料の鍵で聞けて、1 日の上限を抜けられた。12/31）
  const 決めない = await 中継を立てる({ 上流: 上限切れ });
  await 決めない.チャット({ 模型: 'gemini-4-helium', 頭: { 'X-Kyudo-No-Chain': '1' } });
  assert.deepEqual([...new Set(決めない.送った.map((x) => x.鍵))].sort(), ['free1', 'free2', 'free3']);
});

test('設定が読めなくても、AI は今までどおり答える', async () => {
  const 場 = await 中継を立てる({ 上流: 全部だめ });
  場.D1.生.exec('DROP TABLE unei_settei');
  await 場.チャット();
  assert.deepEqual(模型たち(場), 本番の設定.MODEL_CHAIN_STREAM.split(','));
});
