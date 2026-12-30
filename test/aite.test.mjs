/**
 * 運営者が、団体や部員を選んで AI とログインを止める（D1 の unei_settei の行「相手」。src/unei.mjs）。2026-12-24。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { 中継を立てる, 匿名 } from './helpers/chukei.mjs';
import { D1を作る } from './helpers/d1.mjs';
import { 部員を確かめる, 証の控えを忘れる } from '../src/kojin.mjs';
import { 設定を読む, 設定の控えを忘れる } from '../src/unei.mjs';

const 時 = 1798000000000;
const 証 = (団体, 部員) =>
  new Response(
    JSON.stringify({ fields: { groupId: { stringValue: 団体 }, memberId: { stringValue: 部員 } } })
  );
/** 団体 g1 の部員 m1 としての雲。所属の証のほかは、どこでも読める */
const m1の雲 = (道) => (道.startsWith('/member_claims/') ? 証('g1', 'm1') : new Response('{}'));
const 証を読んだ = (場) => 場.読んだ.filter((x) => x.startsWith('/member_claims/')).length;
const 止まった = async (r) => {
  assert.equal(r.status, 503);
  const { error } = await r.json();
  assert.deepEqual([error.印, error.まで], ['止め', null]);
};
const 今日の数 = (場) => 場.D1.生.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM ichinichi').get().n;

// ── AI ──

test('団体の AI を止める：チャット・写真・判定とも断り、Gemini へ送らず、1 日の回数にも数えない。ほかの団体は通る', async () => {
  const 場 = await 中継を立てる();
  場.決める('相手', { 団体: { g1: { AI: 時 } } });
  for (const 呼ぶ of [場.チャット, 場.写真, 場.判定]) await 止まった(await 呼ぶ());
  await 場.待つ();
  assert.deepEqual([場.送った.length, 今日の数(場)], [0, 0]);
  assert.equal((await 場.チャット({ 頭: { 'X-Kyudo-Group': 'g2' } })).status, 200);
});

test('団体の AI を止める：団体の見出しを外しても、所属の証から見つけて断る', async () => {
  const 場 = await 中継を立てる({ 雲: m1の雲, 本人: 匿名 });
  場.決める('相手', { 団体: { g1: { AI: 時 } } });
  await 止まった(await 場.チャット({ 頭: { 'X-Kyudo-Group': '' } }));
  assert.equal(場.送った.length, 0);
});

test('団体の 1 日の上限：見出しを外しても、形の違う見出しを付けても、所属の団体で数える（12/31）', async () => {
  for (const 見出し of ['g1', '', '!!!', 'a'.repeat(65)]) {
    const 場 = await 中継を立てる({ 雲: m1の雲, 本人: 匿名 });
    場.決める('上限', { 団体: 2 });
    const 状態たち = [];
    for (let i = 0; i < 3; i++)
      状態たち.push((await 場.チャット({ 頭: { 'X-Kyudo-Group': 見出し } })).status);
    assert.deepEqual(状態たち, [200, 200, 429], `見出し「${見出し.slice(0, 5)}」`);
  }
});

test('1 人だけ止める：その人だけが断られる。同じ団体のほかの人と、団体の持ち主は通る', async () => {
  const 止め = { 人: { g1: { m1: { AI: 時 } } } };
  const 本人の = await 中継を立てる({ 雲: m1の雲, 本人: 匿名 });
  本人の.決める('相手', 止め);
  await 止まった(await 本人の.チャット());
  await 止まった(await 本人の.写真());

  const ほか = await 中継を立てる({
    雲: (道) => (道.startsWith('/member_claims/') ? 証('g1', 'm2') : new Response('{}')),
    本人: 匿名,
  });
  ほか.決める('相手', 止め);
  assert.equal((await ほか.チャット()).status, 200);

  const 持ち主 = await 中継を立てる({ 雲: m1の雲, 本人: { email: 'a@example.com' } });
  持ち主.決める('相手', 止め);
  assert.equal((await 持ち主.チャット()).status, 200);
  assert.equal(証を読んだ(持ち主), 0);
});

test('止めた人のいない団体では、所属の証を読まない（Firestore の読み取りを増やさない）', async () => {
  const 場 = await 中継を立てる({ 雲: m1の雲, 本人: 匿名 });
  場.決める('相手', { 団体: { g2: { AI: 時 } }, 人: { g2: { m1: { AI: 時 } }, g1: {} } });
  assert.equal((await 場.チャット()).status, 200);
  assert.equal(証を読んだ(場), 0);
});

test('ログインを止めた相手は、AI も止まる。証がもう無い人も', async () => {
  const 団体で = await 中継を立てる();
  団体で.決める('相手', { 団体: { g1: { ログイン: 時 } } });
  await 止まった(await 団体で.チャット());

  // 通してよい人かの控えは 10 分残る。そのあいだに証を消された人が、AI だけ使い続けないように
  const 証が無い = (道) =>
    道.startsWith('/member_claims/') ? new Response('{}', { status: 404 }) : new Response('{}');
  const 人で = await 中継を立てる({ 雲: 証が無い, 本人: 匿名 });
  人で.決める('相手', { 人: { g1: { m9: { ログイン: 時 } } } });
  await 止まった(await 人で.チャット());
});

test('所属の証を読めないときは通す（Firestore の不調で、同じ団体の全員を止めない）', async () => {
  for (const 落ちる of [
    () => new Response('{}', { status: 503 }),
    () => new Response('{}', { status: 429 }),
    () => {
      throw new Error('届かない');
    },
  ]) {
    const 場 = await 中継を立てる({
      雲: (道) => (道.startsWith('/member_claims/') ? 落ちる() : new Response('{}')),
      本人: 匿名,
    });
    場.決める('相手', { 人: { g1: { m1: { AI: 時 } } } });
    assert.equal((await 場.チャット()).status, 200);
  }
});

test('壊れた行・知らない形は、無いものとする', async () => {
  for (const 値 of [
    '{こわれた',
    '5',
    { 団体: 5, 人: ['g1'] },
    { 団体: { g1: 5 }, 人: { g1: 'm1' } },
    { 団体: { g1: { ほか: 時 } } },
  ]) {
    const 場 = await 中継を立てる({ 雲: m1の雲, 本人: 匿名 });
    場.決める('相手', 値);
    assert.equal((await 場.チャット()).status, 200, JSON.stringify(値));
  }
  // 団体や部員の番号が、物の持ち前の名と同じでも
  const 場 = await 中継を立てる({ 本人: { email: 'a@example.com' } });
  場.決める('相手', { 団体: { g1: { AI: 時 } } });
  assert.equal((await 場.チャット({ 頭: { 'X-Kyudo-Group': 'constructor' } })).status, 200);
  assert.equal((await 場.チャット({ 頭: { 'X-Kyudo-Group': '__proto__' } })).status, 200);
});

test('だれを止めているかは、アプリへ渡す印（だれでも読める）に入らない', async () => {
  const 場 = await 中継を立てる();
  場.決める('相手', { 団体: { himitsu1: { AI: 時 } }, 人: { himitsu2: { m1: { ログイン: 時 } } } });
  const 字 = await (await 場.呼ぶ('/shirase', { 証なし: true })).text();
  assert.doesNotMatch(字, /himitsu|相手/);
});

// ── 団体ごとの、AI の 1 日の回数（2026-12-25） ──

/** 続けて聞いて、断られるまでに何回通ったか（6 回まで試す） */
async function 何回通るか(場, 団体) {
  let 回 = 0;
  while (回 < 6 && (await 場.チャット({ 頭: { 'X-Kyudo-Group': 団体 } })).status === 200) 回++;
  return 回;
}

test('団体の 1 日の回数：その団体だけ、増やすことも減らすこともできる。ほかの団体は、いつもの上限のまま', async () => {
  const 場 = await 中継を立てる();
  場.決める('上限', { 団体: 2 });
  場.決める('相手', {
    団体: { g1: { 回数: { 団体: 4, まで: null } }, g3: { 回数: { 団体: 1, まで: Date.now() + 60000 } } },
  });
  for (const [団体, 回] of [
    ['g1', 4],
    ['g2', 2],
    ['g3', 1],
  ])
    assert.equal(await 何回通るか(場, 団体), 回, 団体);
});

test('団体の 1 日の回数：その団体の 1 人の上限も変えられる。団体の見出しを外しても効く', async () => {
  const 場 = await 中継を立てる({ 雲: m1の雲, 本人: 匿名 });
  場.決める('上限', { 人: 2 });
  場.決める('相手', { 団体: { g1: { 回数: { 人: 3, まで: null } } } });
  assert.equal(await 何回通るか(場, ''), 3);
  const r = await 場.チャット();
  assert.equal(r.status, 429);
  assert.match((await r.json()).error.message, /人。PerDayPerProject/);
});

test('団体の 1 日の回数：終わりを過ぎた・形の違うものは、いつもの上限に戻る', async () => {
  for (const 回数 of [
    { 団体: 4, まで: Date.now() - 1 },
    { 団体: 0, まで: null },
    { 団体: '4', まで: null },
    { 団体: 100001, まで: null },
    { 団体: 1.5, まで: null },
    4,
    null,
  ]) {
    const 場 = await 中継を立てる();
    場.決める('上限', { 団体: 2 });
    場.決める('相手', { 団体: { g1: { 回数 } } });
    assert.equal(await 何回通るか(場, 'g1'), 2, JSON.stringify(回数));
  }
  const 終わり無し = await 中継を立てる();
  終わり無し.決める('上限', { 団体: 2 });
  終わり無し.決める('相手', { 団体: { g1: { 回数: { 団体: 3 } } } });
  assert.equal(await 何回通るか(終わり無し, 'g1'), 3, '手で書いた行。終わりが無ければ、消すまで');
});

// ── 部員のログイン（POST /kojin） ──

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const 企画 = 'kyudoscoremanager';
/** 部員 m1（個人ID K7MP3X）のいる団体 100001 に、鍵を入れてみる。止め … 行「相手」の値 */
async function 入ってみる({ 相手, 鍵 = 'K7MP3X', 先に読む = false } = {}) {
  証の控えを忘れる();
  設定の控えを忘れる();
  const KAIZEN_DB = D1を作る();
  const env = {
    KAIZEN_DB,
    FIREBASE_SA_KEYS: JSON.stringify({
      [企画]: {
        client_email: 'kojin@example.com',
        private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      },
    }),
  };
  if (先に読む) await 設定を読む(env);
  if (相手) KAIZEN_DB.生.prepare("INSERT INTO unei_settei VALUES ('相手', ?, 1)").run(JSON.stringify(相手));
  const 字 = (v) => ({ stringValue: v });
  const 文書 = {
    '/group_accounts/100001': { id: 字('100001'), verified: { booleanValue: true } },
    '/groups/100001/member_lookup/K7MP3X': { memberId: 字('m1') },
    '/groups/100001/members/m1': { name: 字('見本 太郎') },
  };
  const 書いた = [];
  const 待ち = [];
  const { 状態, 中身 } = await 部員を確かめる(
    new Request('https://chukei.example/kojin', {
      method: 'POST',
      body: JSON.stringify({ 団体: '100001', 鍵 }),
    }),
    env,
    { sub: 'anon-1', aud: 企画, ...匿名 },
    {
      回数に収まるか: async () => true,
      待たずに: (p) => 待ち.push(p),
      送る: async (url, { method } = {}) => {
        if (url.endsWith('/token')) return Response.json({ access_token: 'sa', expires_in: 3600 });
        const 道 = decodeURIComponent(url.replace(/^.*\/documents/, ''));
        if (method === 'PATCH') {
          書いた.push(道);
          return Response.json({});
        }
        return 文書[道] ? Response.json({ fields: 文書[道] }) : Response.json({}, { status: 404 });
      },
    }
  );
  await Promise.all(待ち);
  return {
    状態,
    結果: 中身.結果,
    書いた,
    残した: KAIZEN_DB.生
      .prepare('SELECT result FROM kojin_tries')
      .all()
      .map((x) => x.result),
  };
}

test('ログインを止めた団体・部員は、正しい個人ID でも入れない。所属の証は書かれない', async () => {
  for (const 相手 of [
    { 団体: { 100001: { ログイン: 時 } } },
    { 人: { 100001: { m1: { ログイン: 時, AI: 時 } } } },
  ])
    assert.deepEqual(await 入ってみる({ 相手 }), {
      状態: 200,
      結果: '止めている',
      書いた: [],
      残した: ['止めている'],
    });
});

test('AI だけを止めた相手・ほかの人やほかの団体を止めているときは、入れる', async () => {
  for (const 相手 of [
    undefined,
    { 団体: { 100001: { AI: 時 } }, 人: { 100001: { m1: { AI: 時 } } } },
    {
      団体: { 100002: { ログイン: 時 } },
      人: { 100001: { m2: { ログイン: 時 } }, 100002: { m1: { ログイン: 時 } } },
    },
  ]) {
    const r = await 入ってみる({ 相手 });
    assert.deepEqual([r.結果, r.書いた], ['入れた', ['/member_claims/anon-1']]);
  }
});

test('個人ID が違えば、止めていることは言わない', async () => {
  const r = await 入ってみる({ 相手: { 団体: { 100001: { ログイン: 時 } } }, 鍵: 'ABCDEF' });
  assert.equal(r.結果, '見つからない');
});

test('ログインは設定の控えを使わない（止めた直後の入り直しを通さない）', async () => {
  const r = await 入ってみる({ 相手: { 人: { 100001: { m1: { ログイン: 時 } } } }, 先に読む: true });
  assert.equal(r.結果, '止めている');
});

test('端末の確かめ（App Check）で断るとき、AI の道は Gemini の誤りの形で返す。アプリの部品が文を読める（12/31）', async () => {
  const 場 = await 中継を立てる({ vars: { APPCHECK_MODE: 'enforce', APPCHECK_SKIP_PROJECTS: '' } });
  const r = await 場.チャット();
  assert.equal(r.status, 401);
  const 中身 = await r.json();
  assert.equal(中身.印, 'appcheck');
  assert.match(中身.error.message, /この端末の確かめ/);
  assert.equal(場.送った.length, 0);
});
