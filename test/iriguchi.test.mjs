/**
 * 入口（src/index.mjs）と、順番待ちの Durable Object（src/junban.mjs）。
 * 前は src/hontai.mjs から先しか検査が読まず、書き出しの付け忘れ・つなぎ違いは配ってみるまで分からなかった（2027-01-02）。
 * cloudflare:workers は Cloudflare の中にしか無いので、DurableObject だけの代わりを置いて読む
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

registerHooks({
  resolve: (名, 場, 次) =>
    名 === 'cloudflare:workers'
      ? {
          url: 'data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}',
          shortCircuit: true,
        }
      : 次(名, 場),
});
const 入口 = await import('../src/index.mjs');
const { 順番の口 } = await import('../src/junban-keisan.mjs');

test('入口が出すのは、Worker と、wrangler.toml に書いた Durable Object のクラスだけ', () => {
  const 設定 = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const クラスたち = [...new Set([...設定.matchAll(/^class_name = "(\w+)"/gm)].map((m) => m[1]))];
  assert.deepEqual(Object.keys(入口).sort(), ['default', ...クラスたち].sort());
  assert.equal(typeof 入口.default.fetch, 'function');
  // 見回り（crons）を書いたら、受ける口も要る
  if (/^crons = /m.test(設定)) assert.equal(typeof 入口.default.scheduled, 'function');
});

test('順番待ち：本物の Durable Object につなぎ、押さえる → 埋まる → 直すと空く', async () => {
  const 実体 = new Map();
  const env = {
    JUNBAN: {
      idFromName: (名) => 名,
      get: (名) => {
        if (!実体.has(名)) 実体.set(名, new 入口.Junban({}, {}));
        const 一つ = 実体.get(名);
        return { fetch: (道, 添え) => 一つ.fetch(new Request(道, 添え)) };
      },
    },
  };
  const 頼み = { 見込み: 30000, 鍵の数: 2, 上限: 50000, 始めの鍵: 0 };
  // 呼ぶたびに口を作り直しても（別の頼み）、同じ実体の同じ帳面を見る
  const 一 = await 順番の口(env).押さえる(頼み);
  const 二 = await 順番の口(env).押さえる(頼み);
  assert.deepEqual([一.待ち, 二.待ち], [0, 0]);
  assert.notEqual(一.鍵, 二.鍵, '埋まりそうな鍵を避ける');
  const 三 = await 順番の口(env).押さえる(頼み);
  assert.ok(三.待ち > 0 && 三.鍵 === undefined, 'どの鍵にも空きが無ければ、待つ長さだけを返す');
  await 順番の口(env).直す({ 鍵: 一.鍵, id: 一.id, 量: 1000 });
  const 四 = await 順番の口(env).押さえる(頼み);
  assert.deepEqual([四.待ち, 四.鍵], [0, 一.鍵]);
  assert.equal(実体.size, 1);
  // 知らない道・読めない体でも落ちない
  const 返 = await 実体.get('hantei').fetch(new Request('https://x/shiranai', { method: 'POST', body: '{' }));
  assert.deepEqual([返.status, await 返.json()], [200, {}]);
});
