/** AI チャットで 2 つの模型に同時に聞く（src/douji.mjs。2026-12-24）。 node --test test/ */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert';
import { 同時に送る, 断られた鍵を書く } from '../src/douji.mjs';
import { 送り直す訳, 締め切りの返事, 決めた模型たち, 上流へ送る, 枠切れを忘れる } from '../src/hontai.mjs';

const 候補 = ['h', 's'].map((模型) => ({ 模型, 道: '/' + 模型 }));
const 誤り = (n) =>
  new Response(JSON.stringify({ error: { code: n, status: 'X', message: 'だめ' } }), { status: n });
const 後で = (ms, signal, f) =>
  new Promise((r, x) => {
    const t = setTimeout(() => r(f()), ms);
    signal.addEventListener('abort', () => (clearTimeout(t), x(new Error('abort'))));
  });
const 流す = (台本, 他 = {}) => {
  const 送った = [];
  const 止まった = [];
  return 同時に送る({
    候補,
    鍵たち: ['k0', 'k1', 'k2'],
    始めの鍵: 0,
    送り直す訳,
    締め切りの返事,
    待つ: async () => {},
    一回送る: (一つ, 鍵, signal) => {
      signal.addEventListener('abort', () => 止まった.push(一つ.模型));
      送った.push(一つ.模型 + 鍵);
      return 台本(一つ.模型, 鍵, signal, 送った.filter((x) => x[0] === 一つ.模型).length);
    },
    ...他,
  }).then((r) => ({ ...r, 送った, 止まった }));
};

test('先に答え始めたほうを使い、もう片方は止める。鍵は別々', async () => {
  const r = await 流す((m, k, s) => 後で(m === 'h' ? 200 : 10, s, () => new Response(m)));
  assert.equal(r.使った模型, 's');
  assert.equal(await r.返事.text(), 's');
  assert.deepStrictEqual(r.送った, ['hk0', 'sk1']);
  assert.deepStrictEqual(r.止まった, ['h']);
});

test('片方が混んでいても、答えるほうを待つ。混みは送り直す', async () => {
  const r = await 流す(async (m, k, s, 回) => (m === 'h' ? 後で(30, s, () => new Response('h')) : 誤り(503)));
  assert.equal(r.使った模型, 'h');
  assert.ok(r.混んだ >= 1);
});

test('断られた鍵（403）は次の鍵へ替え、番を知らせる。429 は知らせない', async () => {
  const 断り = [];
  const r = await 流す(async (m, k) => (k === 'k0' ? 誤り(403) : k === 'k1' ? 誤り(429) : new Response(m)), {
    断られた鍵: (番, 返り) => 断り.push([番, 返り.status]),
  });
  assert.equal(r.返事.status, 200);
  assert.ok(断り.length >= 1 && 断り.every(([番, 状]) => 番 === 0 && 状 === 403));
});

test('どちらも答えなければ、全体の上限で締め切りの 503（足し算にならない）', async () => {
  const 始め = Date.now();
  const r = await 流す((m, k, s) => 後で(5000, s, () => new Response(m)), { 全体の上限: 60 });
  assert.equal(r.返事.status, 503);
  assert.match(await r.返事.text(), /締め切りまで待ちました/);
  assert.equal(r.遅かった, 2);
  assert.ok(Date.now() - 始め < 1000);
});

test('どの鍵も上限（429）なら 429、体がおかしい（400）なら送り直さず 400', async () => {
  const 枠 = await 流す(async () => 誤り(429));
  assert.equal(枠.返事.status, 429);
  assert.equal(枠.送った.length, 6);
  const 体 = await 流す(async () => 誤り(400));
  assert.equal(体.返事.status, 400);
  assert.equal(体.送った.length, 2);
});

test('断られた鍵の記録に、鍵と企画の番号を残さない', async () => {
  let 書いた;
  const env = { KAIZEN_DB: { prepare: () => ({ bind: (...x) => ((書いた = x), { run: async () => {} }) }) } };
  const 文 = JSON.stringify({
    error: {
      status: 'PERMISSION_DENIED',
      message: "Consumer 'api_key:AIzaSyABC-_1' of projects/123456789 (987654321) has been suspended.",
    },
  });
  await 断られた鍵を書く(env, 1, new Response(文, { status: 403 }), 5);
  assert.equal(書いた[0], 2);
  assert.ok(!/AIza|123456789|987654321/.test(書いた[2]), 書いた[2]);
  assert.match(書いた[2], /suspended/);
});

const 有料 = { 候補: { 模型: 'p', 道: '/p' }, 鍵たち: ['paid'] };
test('無料の鍵が全部枠切れ・断りのときだけ、有料の鍵で 1 つの模型に 1 回聞く', async () => {
  const r = await 流す(async (m, k) => (k === 'paid' ? new Response('p') : 誤り(k === 'k0' ? 403 : 429)), {
    有料,
  });
  assert.equal(r.使った模型, 'p');
  assert.equal(r.返事.status, 200);
  assert.deepStrictEqual(
    r.送った.filter((x) => x.includes('paid')),
    ['ppaid']
  );
});

test('混雑（503）でも、無料の鍵で送り尽くしたら最後に有料の鍵で聞く（12/24 本人「最終は有料を使うようにする」）', async () => {
  const r = await 流す(async (c, 鍵) => (鍵 === 'paid' ? new Response('ok') : 誤り(503)), { 有料 });
  assert.equal(r.返事.status, 200);
  assert.equal(r.使った模型, 有料.候補.模型);
  assert.ok(r.送った.findIndex((x) => x.includes('paid')) === r.送った.length - 1, '無料が先');
});

test('無料の鍵が待っても答え始めなければ有料でも聞き、先に答えたほうを使う。間に合えば有料は使わない', async () => {
  const 後で = (ms, 返事) => new Promise((r) => setTimeout(() => r(返事), ms));
  const 流 = (無料ms, 有料ms, 他 = {}) =>
    流す((c, 鍵) => (鍵 === 'paid' ? 後で(有料ms, new Response('有料')) : 後で(無料ms, new Response('無料'))), {
      有料,
      有料までの間: 60,
      全体の上限: 1000,
      ...他,
    });
  const 早い = await 流(10, 10);
  assert.equal(await 早い.返事.text(), '無料');
  assert.ok(!早い.送った.some((x) => x.includes('paid')));
  const 遅い = await 流(600, 10);
  assert.equal(await 遅い.返事.text(), '有料');
  assert.equal(遅い.止まった.length >= 2, true, '無料の列は止める');
  assert.equal(await (await 流(150, 600)).返事.text(), '無料');
  // 有料の 1 日の上限なら、無料の答えを待ち続ける
  const 上限 = await 流(200, 10, { 有料: { ...有料, 送ってよいか: async () => false } });
  assert.equal(await 上限.返事.text(), '無料');
});

test('頼みの形がおかしい（400）ときは、有料の鍵でも聞かない', async () => {
  const r = await 流す(async () => 誤り(400), { 有料 });
  assert.equal(r.返事.status, 400);
  assert.ok(!r.送った.some((x) => x.includes('paid')));
});

test('有料の鍵もだめなら、その返事を返す（送り直しを続けない）', async () => {
  const r = await 流す(async (m, k) => 誤り(k === 'paid' ? 402 : 429), { 有料 });
  assert.equal(r.返事.status, 429); // 無料の鍵の枠切れを返す（アプリは「今日の上限」と案内する）
  assert.equal(r.送った.filter((x) => x.includes('paid')).length, 1);
});

test('決めた模型：アプリが頼んだ模型が並びに無くても、決めた模型へ送る（12/24：helium だけにしても 3.6 へ行っていた）', () => {
  const 道 = '/v1beta/models/gemini-3.6-flash:streamGenerateContent';
  assert.deepStrictEqual(決めた模型たち(道, 'gemini-4-helium'), [
    { 模型: 'gemini-4-helium', 道: '/v1beta/models/gemini-4-helium:streamGenerateContent' },
  ]);
  assert.deepStrictEqual(決めた模型たち(道, ''), []);
  assert.deepStrictEqual(決めた模型たち(道, undefined), []);
});

test('枠切れと断られる鍵が混ざるときは、どの順に当たっても枠切れ（429）を返す（同時・順に の両方）', async () => {
  for (const 断る鍵 of ['k0', 'k1', 'k2']) {
    const r = await 流す(async (m, k) => 誤り(k === 断る鍵 ? 403 : 429));
    assert.equal(r.返事.status, 429, '同時 ' + 断る鍵);
    枠切れを忘れる();
    const 順 = await 上流へ送る({
      候補: [{ 模型: 'gemini-3.6-flash', 道: '/v1beta/models/gemini-3.6-flash:generateContent' }],
      鍵たち: ['k0', 'k1', 'k2'],
      始めの鍵: 0,
      search: '',
      method: 'POST',
      体: new TextEncoder().encode('{}'),
      fetch: async (_u, i) => 誤り(i.headers.get('x-goog-api-key') === 断る鍵 ? 403 : 429),
      待つ: async () => {},
    });
    assert.equal(順.返事.status, 429, '順に ' + 断る鍵);
  }
});

test('枠切れ → 混み → 断られる鍵 の順に当たっても、断り（403）を返さない（12/24：ログインの案内が誤って出た）', async () => {
  let 番 = 0;
  const 順 = [429, 503, 429, 403];
  const r = await 流す(async () => 誤り(順[Math.min(番++, 3)]), { 候補: 候補.slice(0, 1) });
  assert.notEqual(r.返事.status, 403);
  // 混みだけのあとに断られても同じ
  番 = 0;
  const 二 = [503, 403, 403, 403];
  const r2 = await 流す(async () => 誤り(二[Math.min(番++, 3)]), { 候補: 候補.slice(0, 1) });
  assert.equal(r2.返事.status, 503);
});

test('有料の鍵は、送るたびに 1 日の上限を先に見る。だめなら送らず、無料の鍵の枠切れを返す', async () => {
  let 残り = 1;
  const 有 = { ...有料, 送ってよいか: async () => 残り-- > 0 };
  const 台本 = async (m, k) => (k === 'paid' ? new Response('p') : 誤り(429));
  assert.equal((await 流す(台本, { 有料: 有 })).返事.status, 200);
  const r = await 流す(台本, { 有料: 有 });
  assert.equal(r.返事.status, 429);
  assert.ok(!r.送った.some((x) => x.includes('paid')));
});

test('有料の鍵が混んでいるときの送り直しも 1 回ずつ数え、3 回で止める', async () => {
  let 数 = 0;
  const r = await 流す(async (m, k) => 誤り(k === 'paid' ? 503 : 429), {
    有料: { ...有料, 送ってよいか: async () => (数++, true) },
  });
  assert.equal(r.送った.filter((x) => x.includes('paid')).length, 3);
  assert.equal(数, 3);
});

const 上限の返事 = (種) =>
  new Response(
    JSON.stringify({
      error: {
        code: 429,
        status: 'RESOURCE_EXHAUSTED',
        details: [
          { violations: [{ quotaId: `GenerateRequestsPer${種}PerProjectPerModel-FreeTier` }] },
          ...(種 === 'Minute' ? [{ retryDelay: '20s' }] : []),
        ],
      },
    }),
    { status: 429 }
  );
test('1 日と 1 分の上限が混ざったら、どの順でも 1 分のほうを返す（同時・順に の両方）', async () => {
  for (const 分の鍵 of ['k0', 'k1', 'k2']) {
    const 返す = (k) => 上限の返事(k === 分の鍵 ? 'Minute' : 'Day');
    // 片方の模型だけに 1 分の上限があっても同じ
    const r = await 流す(async (m, k) => (m === 's' ? 返す(k) : 上限の返事('Day')));
    const 文 = await r.返事.text();
    assert.match(文, /PerMinute/, '同時 ' + 分の鍵);
    assert.doesNotMatch(文, /PerDay/);
    枠切れを忘れる();
    const 順 = await 上流へ送る({
      候補: [{ 模型: 'gemini-3.6-flash', 道: '/v1beta/models/gemini-3.6-flash:generateContent' }],
      鍵たち: ['k0', 'k1', 'k2'],
      始めの鍵: 0,
      search: '',
      method: 'POST',
      体: new TextEncoder().encode('{}'),
      fetch: async (_u, i) => 返す(i.headers.get('x-goog-api-key')),
      待つ: async () => {},
    });
    assert.match(await 順.返事.text(), /PerMinute/, '順に ' + 分の鍵);
  }
});

test('どの鍵も 1 日の上限なら、1 日の上限のまま返し、有料の鍵を使う', async () => {
  const r = await 流す(async () => 上限の返事('Day'));
  assert.match(await r.返事.text(), /PerDayPerProject/);
  const p = await 流す(async (m, k) => (k === 'paid' ? new Response('p') : 上限の返事('Day')), { 有料 });
  assert.equal(p.使った模型, 'p');
});

test('1 分の上限 → 混み → 1 日の上限 の順でも、1 分のほうを返す（12/24：でたらめに当てる試しで見つかった）', async () => {
  let 番 = 0;
  const 並び = [() => 上限の返事('Minute'), () => 誤り(503), () => 上限の返事('Day'), () => 上限の返事('Day')];
  const r = await 流す(async () => 並び[Math.min(番++, 3)](), { 候補: 候補.slice(0, 1) });
  assert.match(await r.返事.text(), /PerMinute/);
});

test('枠切れの鍵を 2 度数えない：混んでいるだけの鍵で待ち続け、有料は最後だけ（12/24）', async () => {
  const r = await 流す(async (c, 鍵) => (鍵 === 'paid' ? new Response('ok') : 鍵 === 'k1' ? 誤り(503) : 上限の返事('Day')), {
    候補: 候補.slice(0, 1),
    鍵たち: ['k0', 'k1'],
    始めの鍵: 0,
    有料,
  });
  assert.equal(r.返事.status, 200);
  assert.equal(r.送った.filter((x) => x.includes('k1')).length, 11);
  assert.equal(r.送った.filter((x) => x.includes('k0')).length, 1);
});

test('片方の模型だけ枠切れで、もう片方が間に合って答えるなら、有料の鍵は使わない', async () => {
  const r = await 流す(async (m, k, s) => (m === 'h' ? 誤り(429) : 後で(30, s, () => new Response('s'))), { 有料 });
  assert.equal(r.使った模型, 's');
  assert.ok(!r.送った.some((x) => x.includes('paid')));
});

test('どの鍵も 1 分の上限なら有料の鍵で聞く。有料が 1 日の上限なら 1 分の 429 を返す（12/24 本人「有料で聞く」）', async () => {
  const 台本 = async (m, k) => (k === 'paid' ? new Response('p') : 上限の返事('Minute'));
  assert.equal((await 流す(台本, { 有料 })).使った模型, 'p');
  const 上限 = await 流す(台本, { 有料: { ...有料, 送ってよいか: async () => false } });
  assert.match(await 上限.返事.text(), /PerMinute/);
  assert.ok(!上限.送った.some((x) => x.includes('paid')));
});

test('送り足す：答えなければ待ったまま別の鍵でもう 1 つ送り、先に答えたほうを使う（写真。12/24 本人「うん」）', async () => {
  const 一つ = { 候補: 候補.slice(0, 1), 送り足す間: 40, 全体の上限: 2000 };
  const 遅い1回目 = (m, k, s, 回) => 後で(回 === 1 ? 900 : 10, s, () => new Response(k));
  const r = await 流す(遅い1回目, 一つ);
  assert.equal(await r.返事.text(), 'k1');
  assert.equal(r.足した, true);
  assert.deepStrictEqual(r.送った, ['hk0', 'hk1']);
  assert.ok(r.止まった.length >= 1, '元の頼みは止める');
  // 元の頼みが先に答えたらそちら
  const 元 = await 流す((m, k, s, 回) => 後で(回 === 1 ? 90 : 900, s, () => new Response(k)), 一つ);
  assert.equal(await 元.返事.text(), 'k0');
  assert.equal(元.足した, false);
  // 間に合えば送り足さない。送り足す間 が無ければ（AI チャット）いつまでも送り足さない
  assert.equal((await 流す((m, k, s) => 後で(5, s, () => new Response(k)), 一つ)).送った.length, 1);
  assert.equal((await 流す((m, k, s) => 後で(100, s, () => new Response(k)), { 候補: 一つ.候補 })).送った.length, 1);
});

test('送り足す：枠切れの模型と鍵は避け、まだ待っている模型へ送る。別の鍵が無ければ送らない', async () => {
  const r = await 流す(
    async (m, k, s) => (m === 'h' || k === 'k2' ? 上限の返事('Day') : k === 'k1' ? 後で(900, s, () => new Response(k)) : new Response(k)),
    { 送り足す間: 40, 全体の上限: 2000 }
  );
  assert.equal(r.使った模型, 's');
  assert.equal(r.足した, true);
  assert.equal(r.送った.filter((x) => x[0] === 'h').length, 3, 'h は 3 本とも枠切れ。送り足さない');
  const 一本 = await 流す((m, k, s) => 後で(120, s, () => new Response(k)), {
    候補: 候補.slice(0, 1),
    鍵たち: ['k0'],
    送り足す間: 20,
  });
  assert.equal(一本.送った.length, 1);
});

test('送り足す：全部だめなら 15 秒を待たずに返す・有料へ移る。答えなければ締め切りの 503', async () => {
  const 始め = Date.now();
  const だめ = await 流す(async () => 誤り(429), { 送り足す間: 5000 });
  assert.equal(だめ.返事.status, 429);
  assert.equal((await 流す(async () => 誤り(400), { 送り足す間: 5000 })).返事.status, 400);
  const 有 = await 流す(async (m, k) => (k === 'paid' ? new Response('p') : 誤り(429)), { 有料, 送り足す間: 5000 });
  assert.equal(有.有料, true);
  assert.ok(Date.now() - 始め < 1000);
  const 切 = await 流す((m, k, s) => 後で(5000, s, () => new Response(m)), { 送り足す間: 20, 全体の上限: 100 });
  assert.equal(切.返事.status, 503);
  assert.equal(切.送った.length, 3);
});
