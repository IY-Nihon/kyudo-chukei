/**
 * Gemini Decision の道（2026-12-15。既定は 2・予備は 1＝12/17 本人。記録表の書き方を見分ける）。体の確かめと、上流へ送る体が変わらないこと。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 判定の体を確かめる, 判定の候補, 判定の模型, 判定の予備, 判定の道, 判定の上限, 上流へ送る, 通す問い } from '../src/hontai.mjs';

const 体 = (o = {}) =>
  JSON.stringify({
    model: 判定の模型,
    input: [{ type: 'text', text: '札1:' }, { type: 'image', data: '', mime_type: 'image/jpeg' }],
    questions: { k1: { type: 'choice', instructions: 'どちら', criteria: { a: 'A', b: 'B' } } },
    ...o,
  });

test('判定の体：アプリの形は通す', () => {
  assert.equal(判定の体を確かめる(体()), null);
  assert.equal(判定の体を確かめる(体({ model: 'models/' + 判定の模型 })), null);
});

test('判定の体：ほかの模型・中身なし・読めない体は断る', () => {
  assert.ok(判定の体を確かめる(体({ model: 'gemini-3.6-flash' })));
  assert.ok(判定の体を確かめる(体({ model: undefined })));
  assert.ok(判定の体を確かめる(null));
  assert.ok(判定の体を確かめる('{'));
  assert.ok(判定の体を確かめる('[]'));
});

test('判定の体：入力・問いの数に上限（1 回に 1,000 問まで送れるので枠を食わせない）', () => {
  assert.ok(判定の体を確かめる(体({ input: [] })));
  assert.ok(判定の体を確かめる(体({ input: Array.from({ length: 判定の上限.入力 + 1 }, () => ({ type: 'text', text: 'x' })) })));
  assert.ok(判定の体を確かめる(体({ questions: {} })));
  const 多い = Object.fromEntries(Array.from({ length: 判定の上限.問い + 1 }, (_, i) => ['k' + i, { type: 'yes_no', instructions: 'x' }]));
  assert.ok(判定の体を確かめる(体({ questions: 多い })));
  assert.ok(判定の体を確かめる(体({ questions: [] })));
});

test('上流へ送る：判定は体を変えずに /v1beta/decisions へ送り、429 なら次の鍵', async () => {
  const 送った = [];
  const 元 = new TextEncoder().encode(体());
  const 結果 = await 上流へ送る({
    候補: [{ 模型: 判定の模型, 道: 判定の道 }],
    頼んだ模型: 判定の模型,
    鍵たち: ['k0', 'k1'],
    始めの鍵: 0,
    search: '',
    method: 'POST',
    体: 元,
    骨の字: 体(),
    種: 'application/json',
    fetch: async (url, o) => {
      送った.push({ url, 鍵: o.headers.get('x-goog-api-key'), 体: new TextDecoder().decode(o.body) });
      return 送った.length === 1
        ? new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota' } }), { status: 429 })
        : new Response('{"answers":{}}', { status: 200 });
    },
    待つ: async () => {},
  });
  assert.equal(結果.返事.status, 200);
  assert.deepStrictEqual(送った.map((x) => x.url), ['https://generativelanguage.googleapis.com/v1beta/decisions', 'https://generativelanguage.googleapis.com/v1beta/decisions']);
  assert.deepStrictEqual(送った.map((x) => x.鍵), ['k0', 'k1']);
  assert.ok(送った.every((x) => x.体 === 体()), '体を変えない（考える量を差さない）');
  assert.equal(結果.使った模型, 判定の模型);
});

const 試す = async (答える, 注文 = {}) => {
  const 送った = [];
  const 字 = 体({ input: [{ type: 'text', text: '"model":"gemini-decision-2"' }] });
  const 結果 = await 上流へ送る({
    候補: 判定の候補(new TextEncoder().encode(字)),
    頼んだ模型: 判定の模型,
    鍵たち: ['k0', 'k1'],
    始めの鍵: 0,
    search: '',
    method: 'POST',
    体: new TextEncoder().encode(字),
    骨の字: 字,
    種: 'application/json',
    遅いを覚えない: true,
    fetch: (url, o) => {
      const j = JSON.parse(new TextDecoder().decode(o.body));
      送った.push(j);
      return 答える(j.model, o);
    },
    待つ: async () => {},
    ...注文,
  });
  return { 結果, 送った };
};
const だめ = (code, status) => new Response(JSON.stringify({ error: { code, status, message: 'x' } }), { status: code });

test('判定：既定は Decision 2。答えれば予備へは送らない', async () => {
  const { 結果, 送った } = await 試す(async () => new Response('{"answers":{}}', { status: 200 }));
  assert.deepStrictEqual(送った.map((x) => x.model), ['gemini-decision-2']);
  assert.equal(結果.使った模型, 判定の模型);
});

test('判定：混んだ・無くなった・つながらない・遅いときは、名だけ替えた同じ体を Decision 1 へ', async () => {
  const 良い = () => new Response('{"answers":{}}', { status: 200 });
  const 場合 = {
    混んだ: async (m) => (m === 判定の予備 ? 良い() : だめ(503, 'UNAVAILABLE')),
    無い: async (m) => (m === 判定の予備 ? 良い() : だめ(404, 'NOT_FOUND')),
    つながらない: async (m) => {
      if (m !== 判定の予備) throw new Error('fetch failed');
      return 良い();
    },
    遅い: (m, o) =>
      m === 判定の予備
        ? Promise.resolve(良い())
        : new Promise((_, 断る) => o.signal.addEventListener('abort', () => 断る(new Error('abort')))),
  };
  for (const [名, 答える] of Object.entries(場合)) {
    const { 結果, 送った } = await 試す(答える, { 待ちの上限: 30 });
    assert.equal(結果.返事.status, 200, 名);
    assert.deepStrictEqual(送った.map((x) => x.model), [判定の模型, 判定の予備], 名);
    assert.deepStrictEqual({ ...送った[1], model: 0 }, { ...送った[0], model: 0 }, 名 + '：模型の名のほかは同じ');
    assert.equal(結果.使った模型, 判定の予備, 名);
  }
});

test('判定：遅かったことを覚えない（次もまた Decision 2 から）', async () => {
  const 遅い = (m, o) =>
    m === 判定の予備
      ? Promise.resolve(new Response('{"answers":{}}', { status: 200 }))
      : new Promise((_, 断る) => o.signal.addEventListener('abort', () => 断る(new Error('abort'))));
  await 試す(遅い, { 待ちの上限: 30 });
  const { 送った } = await 試す(async () => new Response('{"answers":{}}', { status: 200 }));
  assert.equal(送った[0].model, 判定の模型);
});

test('判定：切り替えないとき（X-Kyudo-No-Chain）は予備を付けない', () => {
  assert.deepStrictEqual(判定の候補(null).map((x) => x.模型), [判定の模型]);
});

test('問いの多い頼み（立ち順）は既定の模型を長く待つ。少ない頼みは今までの 3.5 秒', async () => {
  const { 判定の待ちを決める, 判定の問いの数, 判定の待ち, 判定の長い待ち } = await import('../src/hontai.mjs');
  assert.strictEqual(判定の待ちを決める(1), 判定の待ち);
  assert.strictEqual(判定の待ちを決める(40), 判定の待ち);
  assert.strictEqual(判定の待ちを決める(41), 判定の長い待ち);
  assert.strictEqual(判定の問いの数(JSON.stringify({ questions: { a: {}, b: {} } })), 2);
  assert.strictEqual(判定の問いの数('こわれた'), 0);
});

test('問いの多い頼みは予備へ移らない（候補は既定の 1 つだけになる形を、判定の候補(null) で作る）', () => {
  assert.strictEqual(判定の候補(null).length, 1);
  assert.strictEqual(判定の候補(null)[0].模型, 判定の模型);
});

test('上流へ渡すのは alt=sse だけ（key などは渡さない）', () => {
  const 見る = (q) => 通す問い(new URL('https://x.example/v1beta/a' + q).searchParams);
  assert.equal(見る('?alt=sse'), '?alt=sse');
  assert.equal(見る('?alt=sse&key=warui'), '?alt=sse');
  assert.equal(見る('?key=warui'), '');
  assert.equal(見る('?%6bey=warui&alt=json'), '');
  assert.equal(見る(''), '');
});

test('予備の体は、写真を字にほどかずに作る（名が後ろにあっても・写真が大きくても同じ中身）', () => {
  const 写真 = 'QUJD'.repeat(700000);
  const 元の字 = TextDecoder.prototype.decode;
  for (const 形 of [
    { model: 'gemini-decision-2', input: [{ type: 'image', data: 写真 }], questions: { 一: '二「"model":"gemini-decision-2"」' } },
    { input: [{ type: 'text', text: '"model":"gemini-decision-2"' }, { type: 'image', data: 写真 }], model: 'models/gemini-decision-2' },
  ]) {
    const 体 = new TextEncoder().encode(JSON.stringify(形));
    let ほどいた = 0;
    TextDecoder.prototype.decode = function (x, ...残り) {
      ほどいた += x ? x.byteLength : 0;
      return 元の字.call(this, x, ...残り);
    };
    let 出;
    try {
      出 = 判定の候補(体)[1].体を作る();
    } finally {
      TextDecoder.prototype.decode = 元の字;
    }
    assert.ok(ほどいた < 2000, `字にしたバイト ${ほどいた}`);
    assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(出)), { ...形, model: 判定の予備 });
  }
});
