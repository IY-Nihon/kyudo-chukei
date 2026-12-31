/**
 * 思いがけない誤りでも、アプリが読める形で返す（src/hontai.mjs の 落ちても返す）・上流の待ちの上限（src/matsu.mjs）
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import 本体, { 落ちても返す } from '../src/hontai.mjs';
import { 時間つきfetch } from '../src/matsu.mjs';

const 出どころ = 'https://kyudoscoremanager.web.app';
const 頼み = (道 = '/kojin', 見出し = { Origin: 出どころ }) =>
  new Request('https://chukei.example' + 道, { method: 'POST', headers: 見出し });
const 黙って = async (する) => {
  const 元 = console.error;
  const 出た = [];
  console.error = (...x) => 出た.push(x);
  try {
    return [await する(), 出た];
  } finally {
    console.error = 元;
  }
};

test('中で落ちたら、CORS の頭のある 500 を返し、訳は返事に載せず記録に残す', async () => {
  const [返り, 出た] = await 黙って(() =>
    落ちても返す(async () => {
      throw new Error('鍵 abc を読めない');
    })(頼み(), { ALLOWED_ORIGINS: 出どころ }, {})
  );
  assert.equal(返り.status, 500);
  assert.equal(返り.headers.get('Access-Control-Allow-Origin'), 出どころ);
  const 字 = await 返り.text();
  assert.match(JSON.parse(字).error, /少し待って/);
  assert.ok(!字.includes('abc'), '訳が返事に載った');
  assert.equal(出た.length, 1);
  assert.equal(出た[0][1], '/kojin');
});

test('許していない出どころには CORS の頭を付けない。設定が欠けていても 500 で返す', async () => {
  const 落ちる = 落ちても返す(() => {
    throw new Error('x');
  });
  const [よそ] = await 黙って(() => 落ちる(頼み('/kojin', { Origin: 'https://evil.example' }), { ALLOWED_ORIGINS: 出どころ }));
  assert.equal(よそ.status, 500);
  assert.equal(よそ.headers.get('Access-Control-Allow-Origin'), null);
  const [無し] = await 黙って(() => 落ちる(頼み(), undefined));
  assert.equal(無し.status, 500);
});

test('ふだんの返事はそのまま通す', async () => {
  const 返り = await 落ちても返す(本体.fetch)(new Request('https://chukei.example/health'), { ALLOWED_ORIGINS: 出どころ }, {});
  assert.equal(返り.status, 200);
});

test('上流への fetch には待ちの上限が付く。頼みに signal があれば、そちらのまま', async () => {
  const 元 = globalThis.fetch;
  const 見た = [];
  globalThis.fetch = async (道, 頼み) => (見た.push([道, 頼み]), new Response('ok'));
  try {
    await 時間つきfetch('https://a.example/', { method: 'POST' });
    const 自分の = new AbortController().signal;
    await 時間つきfetch('https://a.example/', { signal: 自分の });
    await 時間つきfetch('https://a.example/');
    assert.ok(見た[0][1].signal instanceof AbortSignal);
    assert.equal(見た[0][1].method, 'POST');
    assert.equal(見た[1][1].signal, 自分の);
    assert.ok(見た[2][1].signal instanceof AbortSignal);
  } finally {
    globalThis.fetch = 元;
  }
});
