/**
 * 有料の鍵（GEMINI_PAID_KEYS）は、決めた模型（PAID_MODELS）だけで使う。ほかの模型は無料の鍵のまま（2026-12-20 本人「2,3」）
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert';
import { 上流へ送る, 枠切れを忘れる } from '../src/hontai.mjs';

const 道 = (模型) => `/v1beta/models/${模型}:generateContent`;

test('有料の鍵：helium は有料の鍵だけで呼び、断られたら次の模型（無料の鍵）へ', async () => {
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
  assert.deepStrictEqual(使った[0], ['helium', 'paid'], 'helium を無料の鍵で呼んだ');
  assert.strictEqual(使った.filter(([m]) => m === 'helium').length, 1, '有料の鍵が 1 本なのに helium を送り直した');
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
