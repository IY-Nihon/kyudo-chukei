/** AI チャットで 2 つの模型に同時に聞く（src/douji.mjs。2026-12-24）。 node --test test/ */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert';
import { 同時に送る, 断られた鍵を書く } from '../src/douji.mjs';
import { 送り直す訳, 締め切りの返事 } from '../src/hontai.mjs';

const 候補 = ['h', 's'].map((模型) => ({ 模型, 道: '/' + 模型 }));
const 誤り = (n) =>
  new Response(JSON.stringify({ error: { code: n, status: 'X', message: 'だめ' } }), { status: n });
const 後で = (ms, signal, f) =>
  new Promise((r, x) => {
    const t = setTimeout(() => r(f()), ms);
    signal.addEventListener('abort', () => (clearTimeout(t), x(new Error('abort'))));
  });
const 流す = (台本, 他 = {}) => {
  const 送った = [];
  const 止まった = [];
  return 同時に送る({
    候補,
    鍵たち: ['k0', 'k1', 'k2'],
    始めの鍵: 0,
    送り直す訳,
    締め切りの返事,
    待つ: async () => {},
    一回送る: (一つ, 鍵, signal) => {
      signal.addEventListener('abort', () => 止まった.push(一つ.模型));
      送った.push(一つ.模型 + 鍵);
      return 台本(一つ.模型, 鍵, signal, 送った.filter((x) => x[0] === 一つ.模型).length);
    },
    ...他,
  }).then((r) => ({ ...r, 送った, 止まった }));
};

test('先に答え始めたほうを使い、もう片方は止める。鍵は別々', async () => {
  const r = await 流す((m, k, s) => 後で(m === 'h' ? 200 : 10, s, () => new Response(m)));
  assert.equal(r.使った模型, 's');
  assert.equal(await r.返事.text(), 's');
  assert.deepStrictEqual(r.送った, ['hk0', 'sk1']);
  assert.deepStrictEqual(r.止まった, ['h']);
});

test('片方が混んでいても、答えるほうを待つ。混みは送り直す', async () => {
  const r = await 流す(async (m, k, s, 回) => (m === 'h' ? 後で(30, s, () => new Response('h')) : 誤り(503)));
  assert.equal(r.使った模型, 'h');
  assert.ok(r.混んだ >= 1);
});

test('断られた鍵（403）は次の鍵へ替え、番を知らせる。429 は知らせない', async () => {
  const 断り = [];
  const r = await 流す(async (m, k) => (k === 'k0' ? 誤り(403) : k === 'k1' ? 誤り(429) : new Response(m)), {
    断られた鍵: (番, 返り) => 断り.push([番, 返り.status]),
  });
  assert.equal(r.返事.status, 200);
  assert.ok(断り.length >= 1 && 断り.every(([番, 状]) => 番 === 0 && 状 === 403));
});

test('どちらも答えなければ、全体の上限で締め切りの 503（足し算にならない）', async () => {
  const 始め = Date.now();
  const r = await 流す((m, k, s) => 後で(5000, s, () => new Response(m)), { 全体の上限: 60 });
  assert.equal(r.返事.status, 503);
  assert.match(await r.返事.text(), /締め切りまで待ちました/);
  assert.equal(r.遅かった, 2);
  assert.ok(Date.now() - 始め < 1000);
});

test('どの鍵も上限（429）なら 429、体がおかしい（400）なら送り直さず 400', async () => {
  const 枠 = await 流す(async () => 誤り(429));
  assert.equal(枠.返事.status, 429);
  assert.equal(枠.送った.length, 6);
  const 体 = await 流す(async () => 誤り(400));
  assert.equal(体.返事.status, 400);
  assert.equal(体.送った.length, 2);
});

test('断られた鍵の記録に、鍵と企画の番号を残さない', async () => {
  let 書いた;
  const env = { KAIZEN_DB: { prepare: () => ({ bind: (...x) => ((書いた = x), { run: async () => {} }) }) } };
  const 文 = JSON.stringify({
    error: {
      status: 'PERMISSION_DENIED',
      message: "Consumer 'api_key:AIzaSyABC-_1' of projects/123456789 (987654321) has been suspended.",
    },
  });
  await 断られた鍵を書く(env, 1, new Response(文, { status: 403 }), 5);
  assert.equal(書いた[0], 2);
  assert.ok(!/AIza|123456789|987654321/.test(書いた[2]), 書いた[2]);
  assert.match(書いた[2], /suspended/);
});

const 有料 = { 候補: { 模型: 'p', 道: '/p' }, 鍵たち: ['paid'] };
test('無料の鍵が全部枠切れ・断りのときだけ、有料の鍵で 1 つの模型に 1 回聞く', async () => {
  const r = await 流す(async (m, k) => (k === 'paid' ? new Response('p') : 誤り(k === 'k0' ? 403 : 429)), {
    有料,
  });
  assert.equal(r.使った模型, 'p');
  assert.equal(r.返事.status, 200);
  assert.deepStrictEqual(
    r.送った.filter((x) => x.includes('paid')),
    ['ppaid']
  );
});

test('混雑（503）や、片方の模型だけ枠切れのときは、有料の鍵を使わない', async () => {
  const 混 = await 流す(async (m) => 誤り(m === 'h' ? 503 : 429), { 有料 });
  assert.equal(混.返事.status, 503);
  const 片 = await 流す(async (m, k, s) => (m === 'h' ? 誤り(429) : 後で(30, s, () => new Response('s'))), {
    有料,
  });
  assert.equal(片.使った模型, 's');
  assert.ok(![...混.送った, ...片.送った].some((x) => x.includes('paid')));
});

test('有料の鍵もだめなら、その返事を返す（送り直しを続けない）', async () => {
  const r = await 流す(async (m, k) => 誤り(k === 'paid' ? 402 : 429), { 有料 });
  assert.equal(r.返事.status, 402);
  assert.equal(r.送った.filter((x) => x.includes('paid')).length, 1);
});
