/**
 * Gemini Decision 1 の道（2026-12-15。記録表の書き方を見分ける）。体の確かめと、上流へ送る体が変わらないこと。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert';
import { 判定の体を確かめる, 判定の模型, 判定の道, 判定の上限, 上流へ送る } from '../src/hontai.mjs';

const 体 = (o = {}) =>
  JSON.stringify({
    model: 判定の模型,
    input: [{ type: 'text', text: '札1:' }, { type: 'image', data: '', mime_type: 'image/jpeg' }],
    questions: { k1: { type: 'choice', instructions: 'どちら', criteria: { a: 'A', b: 'B' } } },
    ...o,
  });

test('Decision 1 の体：アプリの形は通す', () => {
  assert.equal(判定の体を確かめる(体()), null);
  assert.equal(判定の体を確かめる(体({ model: 'models/' + 判定の模型 })), null);
});

test('Decision 1 の体：ほかの模型・中身なし・読めない体は断る', () => {
  assert.ok(判定の体を確かめる(体({ model: 'gemini-3.6-flash' })));
  assert.ok(判定の体を確かめる(体({ model: undefined })));
  assert.ok(判定の体を確かめる(null));
  assert.ok(判定の体を確かめる('{'));
  assert.ok(判定の体を確かめる('[]'));
});

test('Decision 1 の体：入力・問いの数に上限（1 回に 1,000 問まで送れるので枠を食わせない）', () => {
  assert.ok(判定の体を確かめる(体({ input: [] })));
  assert.ok(判定の体を確かめる(体({ input: Array.from({ length: 判定の上限.入力 + 1 }, () => ({ type: 'text', text: 'x' })) })));
  assert.ok(判定の体を確かめる(体({ questions: {} })));
  const 多い = Object.fromEntries(Array.from({ length: 判定の上限.問い + 1 }, (_, i) => ['k' + i, { type: 'yes_no', instructions: 'x' }]));
  assert.ok(判定の体を確かめる(体({ questions: 多い })));
  assert.ok(判定の体を確かめる(体({ questions: [] })));
});

test('上流へ送る：Decision 1 は体を変えずに /v1beta/decisions へ送り、429 なら次の鍵', async () => {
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
