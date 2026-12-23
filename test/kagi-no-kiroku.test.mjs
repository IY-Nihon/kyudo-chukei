/**
 * どの鍵で答えたか・どの鍵が断られたかを、番号だけ記録に残すこと（chukei_calls の kagi・kotowari）。2026-12-23。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 上流へ送る, 枠切れを忘れる } from '../src/hontai.mjs';
import { 中継を立てる, 答え, 断り } from './helpers/chukei.mjs';
import { 表の道たち } from './helpers/d1.mjs';

const 道 = (模型) => `/v1beta/models/${模型}:generateContent`;
/** 鍵 → 返事 の決まりで 1 回送る */
async function 送る(返す, { 模型たち = ['gemini-3.6-flash'], 有料 = false, 始めの鍵 = 0 } = {}) {
  枠切れを忘れる();
  const { 答えた鍵, 断られた, 返事 } = await 上流へ送る({
    候補: 模型たち.map((模型) => ({ 模型, 道: 道(模型) })),
    鍵たち: ['a', 'b', 'c'],
    有料の鍵たち: 有料 ? ['p', 'q'] : [],
    有料の模型: ['gemini-4-helium'],
    始めの鍵,
    search: '',
    method: 'POST',
    体: new TextEncoder().encode('{"contents":[]}'),
    待つ: async () => {},
    fetch: async (url, { headers }) =>
      返す(headers.get('x-goog-api-key'), String(url).match(/models\/([^:]+)/)[1]),
  });
  return { 答えた鍵, 断られた, 状態: 返事?.status };
}

test('答えた鍵：始めの鍵から替えて、答えた番号', async () => {
  assert.deepEqual(await 送る((鍵) => (鍵 === 'a' ? 答え('生成') : 断り(429, 'quota')), { 始めの鍵: 1 }), {
    答えた鍵: '1',
    断られた: [],
    状態: 200,
  });
});

test('答えた鍵：有料の鍵は 有1・有2。無料の鍵を先に試したときの番号も合う', async () => {
  const helium = { 模型たち: ['gemini-4-helium'], 有料: true, 始めの鍵: 2 };
  assert.equal((await 送る((鍵) => (鍵 === 'b' ? 答え('生成') : 断り(429)), helium)).答えた鍵, '2');
  assert.equal((await 送る((鍵) => (鍵 === 'q' ? 答え('生成') : 断り(429)), helium)).答えた鍵, '有2');
});

test('答えた鍵：だれも答えなければ空', async () => {
  assert.equal((await 送る(() => 断り(429))).答えた鍵, '');
  assert.equal((await 送る(() => 断り(404))).答えた鍵, '');
  // 中身の無い 200 は、答えたことにしない
  const 空 = await 上流へ送る({
    候補: [{ 模型: 'gemini-3.6-flash', 道: '/v1beta/models/gemini-3.6-flash:streamGenerateContent' }],
    鍵たち: ['a'],
    始めの鍵: 0,
    search: '?alt=sse',
    method: 'POST',
    体: new TextEncoder().encode('{"contents":[]}'),
    fetch: async () => new Response(new ReadableStream({ start: (c) => c.close() })),
  });
  assert.deepEqual([空.返事.status, 空.答えた鍵], [200, '']);
});

test('断られた鍵：401・403・鍵の誤りの 400 を、番号と模型と訳で残す。ふつうの上限（429）と体の誤り（400）は残さない', async () => {
  const 返す = (鍵) =>
    ({
      a: () => 断り(403, 'denied'),
      b: () => 断り(400, 'API key not valid'),
      c: () => 断り(429, 'check your plan and billing'),
    })[鍵]();
  assert.deepEqual(await 送る(返す, { 模型たち: ['gemini-3.6-flash', 'gemini-3.8-flash'] }), {
    答えた鍵: '',
    断られた: [
      '1:gemini-3.6-flash:403',
      '2:gemini-3.6-flash:400',
      '1:gemini-3.8-flash:403',
      '2:gemini-3.8-flash:400',
    ],
    状態: 429,
  });
  assert.deepEqual((await 送る(() => 断り(401))).断られた.length, 3);
  assert.deepEqual((await 送る(() => 断り(400, 'Invalid JSON'))).断られた, []);
});

test('断られた鍵：有料の鍵の前払い切れ（402）と、月の上限（429 の文）は「支払い」', async () => {
  const helium = { 模型たち: ['gemini-4-helium'], 有料: true };
  const 文 = {
    p: () => 断り(402, 'Your prepayment credits are depleted'),
    q: () => 断り(429, 'Your project has exceeded its monthly spending cap.'),
  };
  assert.deepEqual((await 送る((鍵) => (文[鍵] || (() => 断り(429, 'quota')))(), helium)).断られた, [
    '有1:gemini-4-helium:支払い',
    '有2:gemini-4-helium:支払い',
  ]);
  // 無料の鍵のつもりの鍵でも、使える額に届いていれば残す
  assert.deepEqual((await 送る((鍵) => (鍵 === 'b' ? 文.q() : 断り(429)))).断られた, [
    '2:gemini-3.6-flash:支払い',
  ]);
  // 有料の鍵の、ふつうの上限は残さない。「billing」は、ふつうの上限の文にも入っている
  const ふつう = () =>
    断り(429, 'You exceeded your current quota, please check your plan and billing details.');
  assert.deepEqual((await 送る(ふつう, helium)).断られた, []);
});

const 行たち = (場) =>
  場.D1.生
    .prepare('SELECT used, status, kagi, kotowari FROM chukei_calls ORDER BY rowid')
    .all()
    .map((x) => ({ ...x }));
const 三つめだけ答える = ({ 鍵, 種 }) => (鍵 === 'free3' ? 答え(種) : 断り(403));

test('呼んだ記録：答えた鍵と断られた鍵が、呼んだ行に入る', async () => {
  const 場 = await 中継を立てる({ 上流: 三つめだけ答える });
  await 場.チャット();
  await 場.待つ();
  const [{ kotowari, ...行 }, ...ほか] = 行たち(場);
  assert.deepEqual(行, { used: 'gemini-4-hydrogen', status: 200, kagi: '3' });
  assert.match(kotowari, /^([12]:gemini-4-hydrogen:403 ?){0,2}$/); // どの鍵から始めるかはくじ
  assert.equal(ほか.length, 0);
});

test('呼んだ記録：受けた行を書けなかったときの 1 行にも、つながらなかったときにも入る', async () => {
  const 場 = await 中継を立てる({
    上流: ({ 模型 }) => {
      if (模型 === 'gemini-2.5-flash') return 断り(403);
      throw new TypeError('fetch failed');
    },
  });
  場.決める('順', { チャット: ['gemini-2.5-flash', 'gemini-3.8-flash'] });
  const 元 = 場.D1.prepare;
  場.env.KAIZEN_DB = {
    ...場.D1,
    prepare: (文) => {
      if (/VALUES .*0, NULL.*RETURNING rowid/.test(文)) throw new Error('一時の不調');
      return 元(文);
    },
  };
  assert.equal((await 場.チャット()).status, 502);
  await 場.待つ();
  const [行, ...ほか] = 行たち(場);
  assert.equal(行.status, 502);
  assert.deepEqual(
    行.kotowari.split(' ').sort(),
    [1, 2, 3].map((n) => `${n}:gemini-2.5-flash:403`)
  );
  assert.equal(ほか.length, 0);
});

test('見回りの行にも入る', async () => {
  const 答える = await 中継を立てる();
  答える.定時('7 * * * *');
  await 答える.待つ();
  assert.match(行たち(答える)[0].kagi, /^[123]$/);
  const 断る = await 中継を立てる({ 上流: () => 断り(403) });
  断る.定時('7 * * * *');
  await 断る.待つ();
  assert.match(行たち(断る)[0].kotowari, /^[123]:gemini-4-hydrogen:403$/);
  assert.equal(行たち(断る)[0].kagi, '');
});

test('0009 の前の表でも、呼んだ記録は今までどおり残る', async () => {
  const 場 = await 中継を立てる({ 移す: 表の道たち.filter((x) => x < '0009') });
  assert.equal((await 場.チャット()).status, 200);
  場.定時('7 * * * *');
  await 場.待つ();
  const 行 = 場.D1.生.prepare('SELECT used, status FROM chukei_calls').all();
  assert.deepEqual({ ...行[0] }, { used: 'gemini-4-hydrogen', status: 200 });
});
