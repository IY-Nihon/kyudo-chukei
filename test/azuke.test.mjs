import test from 'node:test';
import assert from 'node:assert/strict';
import { 預かる, 預かりを出す, 写真を抜き出す, 預かりを差す } from '../src/hontai.mjs';

const 字 = (t) => new TextEncoder().encode(t);
const 読む = (b) => new TextDecoder().decode(b);
function 偽の置き場() {
  const 中 = new Map();
  return { put: async (r, res) => 中.set(r.url, new Uint8Array(await res.arrayBuffer())), match: async (r) => (中.has(r.url) ? new Response(中.get(r.url)) : undefined) };
}

test('写真を抜き出し、同じ人だけが取り出せる', async () => {
  const 置き場 = 偽の置き場();
  const 体 = 字(JSON.stringify({ model: 'gemini-decision-2', input: [{ type: 'image', data: 'QUJD+/=', mime_type: 'image/jpeg' }], questions: { a: {} } }));
  const 写真 = 写真を抜き出す(体);
  assert.strictEqual(読む(写真), 'QUJD+/=');
  const id = await 預かる('人A', 写真, 置き場);
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.strictEqual(読む(await 預かりを出す('人A', id, 置き場)), 'QUJD+/=');
  assert.strictEqual(await 預かりを出す('人B', id, 置き場), null);
  assert.strictEqual(await 預かりを出す('人A', '../x', 置き場), null);
});

test('"@azuke" を預かった写真に差し替える', () => {
  const 体 = 字(JSON.stringify({ model: 'gemini-decision-2', input: [{ type: 'image', data: '@azuke', mime_type: 'image/jpeg' }], questions: { a: { type: 'noul' } } }));
  const 出 = 預かりを差す(体, 字('QUJD'));
  assert.deepStrictEqual(JSON.parse(読む(出)).input[0].data, 'QUJD');
  assert.strictEqual(JSON.parse(読む(出)).questions.a.type, 'noul');
  assert.strictEqual(預かりを差す(字('{"input":[]}'), 字('x')), null);
});
