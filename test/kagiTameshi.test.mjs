/** 鍵を確かめて入れる道具（scripts/kagi-tameshi.mjs。2026-12-24） */
import test from 'node:test';
import assert from 'node:assert/strict';
import { 鍵を取り出す, 見分ける, 確かめる, 登録できるか } from '../scripts/kagi-tameshi.mjs';

const 甲 = 'nise-' + 'a'.repeat(30);
const 乙 = 'nise-' + 'b'.repeat(30);

test('鍵は , でも改行でも取り出し、同じものは 1 つにする', () => {
  assert.deepEqual(鍵を取り出す(`${甲}, ${乙}\r\n"${甲}"\n`), [甲, 乙]);
  assert.deepEqual(鍵を取り出す('みじかい abc'), []);
});

test('枠切れ・混雑の鍵は使える。無料枠の無い企画・無効・断りは使えない', () => {
  assert.equal(見分ける(200, '').使える, true);
  assert.equal(見分ける(429, 'PerDay limit: 20').使える, true);
  assert.equal(見分ける(429, 'limit: 0, model: x').使える, false);
  assert.equal(見分ける(503, '').使える, true);
  assert.equal(見分ける(403, 'The Gemini API free tier is not available for this project.').使える, false);
  assert.equal(見分ける(400, 'API key not valid').使える, false);
  assert.equal(見分ける(404, '').使える, null);
});

test('片方の模型でも断られたら使わない。つながらなければ分からないとする', async () => {
  let 番 = 0;
  const 混ぜ = async () => new Response('', { status: [200, 403][番++] });
  assert.equal((await 確かめる(甲, 混ぜ)).使える, false);
  assert.equal((await 確かめる(甲, async () => { throw new Error('x'); })).使える, null);
});

test('いちばん新しい版が 100% 配られているときだけ登録する', () => {
  const 版 = (id, t) => ({ id, metadata: { created_on: t } });
  const 版たち = [版('a', '2026-12-20'), 版('b', '2026-12-24')];
  assert.equal(登録できるか(版たち, { versions: [{ version_id: 'b', percentage: 100 }] }), true);
  assert.equal(登録できるか(版たち, { versions: [{ version_id: 'a', percentage: 100 }] }), false);
});
