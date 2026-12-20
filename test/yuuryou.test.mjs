/**
 * 有料の鍵（GEMINI_PAID_KEYS）は、決めた模型（PAID_MODELS）だけで使う。ほかの模型は無料の鍵のまま（2026-12-20 本人「2,3」）
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert';
import { 上流へ送る, 枠切れを忘れる, 段で考える体, 先頭の模型を置く, 有料の鍵を読む } from '../src/hontai.mjs';

const 道 = (模型) => `/v1beta/models/${模型}:generateContent`;

test('有料の鍵：helium がどの鍵でも断られたら次の模型（無料の鍵）へ', async () => {
  枠切れを忘れる();
  const 使った = [];
  const 送り = await 上流へ送る({
    候補: ['gemini-4-helium', 'gemini-3.6-flash'].map((模型) => ({ 模型, 道: 道(模型) })),
    鍵たち: ['free1', 'free2', 'free3'],
    有料の鍵たち: ['paid'],
    有料の模型: ['gemini-4-helium', 'gemini-helium'],
    始めの鍵: 2,
    search: '',
    method: 'POST',
    体: new TextEncoder().encode('{}'),
    fetch: async (url, init) => {
      使った.push([url.includes('helium') ? 'helium' : '3.6', init.headers.get('x-goog-api-key')]);
      return url.includes('helium') ? new Response('{}', { status: 429 }) : new Response('{}', { status: 200 });
    },
    待つ: async () => {},
  });
  assert.strictEqual(送り.返事.status, 200);
  assert.deepStrictEqual(使った.filter(([m]) => m === 'helium').map(([, k]) => k), ['free3', 'free1', 'free2', 'paid']);
  assert.ok(使った.filter(([m]) => m === '3.6').every(([, k]) => k.startsWith('free')), '3.6 を有料の鍵で呼んだ');
});

test('有料の鍵：無ければ helium も今までどおり無料の鍵で呼ぶ', async () => {
  枠切れを忘れる();
  const 鍵 = [];
  await 上流へ送る({
    候補: [{ 模型: 'gemini-4-helium', 道: 道('gemini-4-helium') }],
    鍵たち: ['free1'],
    有料の鍵たち: [],
    有料の模型: ['gemini-4-helium'],
    始めの鍵: 0,
    search: '',
    method: 'POST',
    体: new TextEncoder().encode('{}'),
    fetch: async (_url, init) => (鍵.push(init.headers.get('x-goog-api-key')), new Response('{}', { status: 200 })),
    待つ: async () => {},
  });
  assert.deepStrictEqual(鍵, ['free1']);
});

test('有料の鍵：helium は無料の鍵を先に（始めの鍵から順に）、最後に有料の鍵', async () => {
  枠切れを忘れる();
  const 鍵 = [];
  const 送り = await 上流へ送る({
    候補: ['gemini-4-helium', 'gemini-3.6-flash'].map((模型) => ({ 模型, 道: 道(模型) })),
    鍵たち: ['free1', 'free2', 'free3'],
    有料の鍵たち: ['paid'],
    有料の模型: ['gemini-4-helium'],
    始めの鍵: 1,
    search: '',
    method: 'POST',
    体: new TextEncoder().encode('{}'),
    fetch: async (url, init) => {
      const k = init.headers.get('x-goog-api-key');
      if (url.includes('helium')) 鍵.push(k);
      return new Response('{}', { status: url.includes('helium') && k !== 'paid' ? 429 : 200 });
    },
    待つ: async () => {},
  });
  assert.deepStrictEqual(鍵, ['free2', 'free3', 'free1', 'paid']);
  assert.strictEqual(送り.使った模型, 'gemini-4-helium');
});

test('有料の鍵：前払いが尽きた（402）ら次の模型へ', async () => {
  枠切れを忘れる();
  const 呼んだ = [];
  const 送り = await 上流へ送る({
    候補: ['gemini-4-helium', 'gemini-3.6-flash'].map((模型) => ({ 模型, 道: 道(模型) })),
    鍵たち: ['free1'],
    有料の鍵たち: ['paid'],
    有料の模型: ['gemini-4-helium'],
    始めの鍵: 0,
    search: '',
    method: 'POST',
    体: new TextEncoder().encode('{}'),
    fetch: async (url, init) => {
      呼んだ.push((url.includes('helium') ? 'he:' : '36:') + init.headers.get('x-goog-api-key'));
      if (!url.includes('helium')) return new Response('{}', { status: 200 });
      return new Response('{}', { status: init.headers.get('x-goog-api-key') === 'paid' ? 402 : 429 });
    },
    待つ: async () => {},
  });
  assert.strictEqual(送り.返事.status, 200);
  assert.deepStrictEqual(呼んだ, ['he:free1', 'he:paid', '36:free1']);
});

test('helium の体：考える量 0 は low に替え、無ければ low を足す', () => {
  const 字 = (b) => new TextDecoder().decode(b);
  const 体0 = new TextEncoder().encode('{"contents":[],"generationConfig":{"responseMimeType":"application/json","thinkingConfig":{"thinkingBudget":0}}}');
  assert.match(字(段で考える体(体0, 'low')), /"thinkingConfig":\{"thinkingLevel":"low"\}/);
  assert.doesNotMatch(字(段で考える体(体0, 'low')), /thinkingBudget/);
  const 体無 = new TextEncoder().encode('{"contents":[],"generationConfig":{"responseMimeType":"application/json"}}');
  assert.match(字(段で考える体(体無, 'low')), /"generationConfig":\{"thinkingConfig":\{"thinkingLevel":"low"\},"responseMimeType"/);
  const 体他 = new TextEncoder().encode('{"generationConfig":{"thinkingConfig":{"thinkingBudget":512}}}');
  assert.strictEqual(字(段で考える体(体他, 'low')), 字(体他), '頼んだ人が決めた量は替えない');
});

test('写真の読み取りの先頭の模型：頼まれた模型より前に置く', () => {
  const 候補 = ['gemini-3.6-flash', 'gemini-3.8-flash'].map((模型) => ({ 模型, 道: 道(模型) }));
  const 並び = 先頭の模型を置く(候補, 'gemini-4-helium');
  assert.deepStrictEqual(並び.map((x) => x.模型), ['gemini-4-helium', 'gemini-3.6-flash', 'gemini-3.8-flash']);
  assert.strictEqual(並び[0].道, 道('gemini-4-helium'));
  assert.deepStrictEqual(先頭の模型を置く(候補, '').map((x) => x.模型), ['gemini-3.6-flash', 'gemini-3.8-flash']);
  assert.deepStrictEqual(先頭の模型を置く([{ 模型: '', 道: '/v1beta/models' }], 'gemini-4-helium').length, 1);
});

test('有料の鍵：AI チャットには渡さない（12/20 本人「従量課金のAPIは使わないで」）', () => {
  const env = { GEMINI_PAID_KEYS: ' paid1 , paid2 ' };
  assert.deepStrictEqual(有料の鍵を読む(env, false), ['paid1', 'paid2']);
  assert.deepStrictEqual(有料の鍵を読む(env, true), []);
  assert.deepStrictEqual(有料の鍵を読む({}, false), []);
});
