/**
 * 1 日の回数は、上流（Gemini）へ送る直前に数える（2027-01-02）。
 * 前は受けてすぐ数えたので、AI を使わずに断った分も減り、アプリが待って送り直すたびにまた減った
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 中継を立てる } from './helpers/chukei.mjs';

const 今日の数 = (場) => 場.D1.生.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM ichinichi').get().n;
/** 順番待ちの代わり。答える中身を決められ、呼ばれた道を覚える */
const 順番の代わり = (押さえの答え) => {
  const 呼ばれた = [];
  return {
    呼ばれた,
    idFromName: () => 'x',
    get: () => ({
      fetch: async (住所, init) => {
        const 道 = new URL(住所).pathname;
        呼ばれた.push([道, JSON.parse(init.body)]);
        return new Response(JSON.stringify(道 === '/osaeru' ? 押さえの答え : {}));
      },
    }),
  };
};
const 判定の答え = () => new Response(JSON.stringify({ usage: { total_tokens: 10 } }));

test('順番待ちで断った判定は数えない。通った判定は数える', async () => {
  const 待たせる = await 中継を立てる({ vars: { JUNBAN: 順番の代わり({ 待ち: 3000 }) }, 上流: 判定の答え });
  const r = await 待たせる.判定();
  assert.equal(r.status, 429);
  assert.equal((await r.json()).待ち, 3000);
  assert.equal(今日の数(待たせる), 0);
  const 通す = await 中継を立てる({ vars: { JUNBAN: 順番の代わり({ 待ち: 0, 鍵: 0, id: 'a' }) }, 上流: 判定の答え });
  assert.equal((await 通す.判定()).status, 200);
  assert.ok(今日の数(通す) > 0);
});

test('止めている・写真の預かりが切れた・送れない体は数えない', async () => {
  const 止め = await 中継を立てる();
  止め.決める('止め', { チャット: { まで: null }, 写真: null });
  assert.equal((await 止め.チャット()).status, 503);
  assert.equal(今日の数(止め), 0);
  const 場 = await 中継を立てる();
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  const 頼む = (頭, 体) =>
    場.呼ぶ('/v1beta/decisions', { 方法: 'POST', 頭: { 'Content-Type': 'application/json', 'X-Kyudo-Group': 'g1', ...頭 }, 体 });
  const 切れた = await 頼む({ 'X-Kyudo-Azuke': 'id:00000000-0000-0000-0000-000000000000' }, { model: 'x' });
  assert.equal(切れた.status, 409);
  assert.equal((await 頼む({}, { model: 'x' })).status, 400);
  assert.equal(場.送った.length, 0);
  assert.equal(今日の数(場), 0);
});

test('1 日の上限で断るときは、順番待ちで押さえた鍵を空ける', async () => {
  const 順番 = 順番の代わり({ 待ち: 0, 鍵: 1, id: 'b' });
  const 場 = await 中継を立てる({ vars: { JUNBAN: 順番 }, 上流: 判定の答え });
  場.決める('上限', { 人: 1 });
  assert.equal((await 場.判定()).status, 200);
  await 場.待つ();
  順番.呼ばれた.length = 0;
  const r = await 場.判定();
  assert.match((await r.json()).error.message, /人。PerDayPerProject/);
  await 場.待つ();
  assert.deepEqual(順番.呼ばれた.at(-1), ['/naosu', { 鍵: 1, id: 'b', 量: 0 }]);
  assert.equal(場.送った.length, 1);
});
