import test from 'node:test';
import assert from 'node:assert/strict';
import { 始めの鍵を選ぶ } from '../src/hontai.mjs';

test('始めの鍵：初めはくじ、そのあとは呼ぶたびに次の鍵で、全部の鍵を同じ回数使う', () => {
  const くじ = () => 0.6; // 7 本なら 5 本目（番号 4）
  const 出 = Array.from({ length: 14 }, () => 始めの鍵を選ぶ(7, くじ));
  assert.deepEqual(出.slice(0, 7), [4, 5, 6, 0, 1, 2, 3]);
  for (let 番 = 0; 番 < 7; 番++) assert.equal(出.filter((x) => x === 番).length, 2);
});
