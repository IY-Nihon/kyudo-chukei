/** 団体の登録のメール（POST /touroku。src/touroku.mjs）と、送る側の Apps Script（apps-script/touroku.gs）。2026-12-28 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { 登録のメールを受ける, 一日の数 } from '../src/touroku.mjs';
import 中継 from '../src/hontai.mjs';

const 元 = 'https://kyudoscoremanager.web.app';
const 送り先 = 'https://script.google.com/macros/s/AKfy-cb_1/exec';
const 頼み = { メール: 'bu@school.ac.jp', 団体名: '○○弓道部', 種類: '大学' };

function 偽のDB({ 止め, 壊れた } = {}) {
  const 表 = new Map();
  return {
    表,
    prepare: (文) => {
      let 値 = [];
      const 口 = {
        bind: (...x) => ((値 = x), 口),
        first: async () => {
          if (壊れた) throw new Error('D1');
          if (文.startsWith('SELECT')) {
            if (止め === undefined) throw new Error('no such table: unei_settei');
            return 止め && { value: JSON.stringify(止め) };
          }
          表.set(値[0], (表.get(値[0]) || 0) + (文.startsWith('UPDATE') ? -1 : 1));
          return { n: 表.get(値[0]) };
        },
      };
      return 口;
    },
  };
}
const 環境 = (足す = {}) => ({
  TOUROKU_URL: 送り先,
  TOUROKU_AIKOTOBA: 'himitsu-no-kotoba',
  KAIZEN_DB: 偽のDB(),
  ...足す,
});
async function 頼む(env, { 体 = 頼み, 通信元 = '1.1.1.1', 返事 = { 結果: '送った' }, method = 'POST', ...道具 } = {}) {
  const 送った = [];
  const 結果 = await 登録のメールを受ける(
    new Request('https://c/touroku', {
      method,
      headers: { 'CF-Connecting-IP': 通信元 },
      ...(method === 'POST' && { body: typeof 体 === 'string' ? 体 : JSON.stringify(体) }),
    }),
    env,
    {
      元,
      企画: 'kyudoscoremanager',
      回数に収まるか: async () => true,
      印で止めるか: async () => false,
      送る: async (url, 中) => {
        送った.push({ url, 体: JSON.parse(中.body) });
        if (返事 instanceof Error) throw 返事;
        return new Response(typeof 返事 === 'string' ? 返事 : JSON.stringify(返事));
      },
      今: Date.UTC(2026, 11, 28, 3),
      ...道具,
    }
  );
  return { ...結果, 送った };
}

test('整えて Apps Script に渡し、送れたことだけを返す', async () => {
  const { 状態, 中身, 送った } = await 頼む(環境(), { 体: { ...頼み, メール: ' Bu@School.ac.jp ', 団体名: '日本　弓道部\n' } });
  assert.deepEqual([状態, 中身], [200, { 結果: '送った' }]);
  assert.equal(送った[0].url, 送り先);
  assert.deepEqual(送った[0].体, {
    合言葉: 'himitsu-no-kotoba',
    メール: 'bu@school.ac.jp',
    団体名: '日本　弓道部',
    種類: '大学',
    元,
  });
});

test('Apps Script がリンクや訳を返しても、返事に混ぜない', async () => {
  for (const 結果 of ['送った', 'だめ']) {
    const { 中身 } = await 頼む(環境(), { 返事: { 結果, 訳: 'わけ', リンク: 'https://x/?oobCode=HIMITSU' } });
    assert.deepEqual(Object.keys(中身), ['結果']);
    assert.doesNotMatch(JSON.stringify(中身), /oobCode|わけ|himitsu/);
  }
});

test('置いていない・宛先が Apps Script でないときは 404 で、どこへも送らない', async () => {
  for (const 足す of [
    { TOUROKU_URL: '' },
    { TOUROKU_AIKOTOBA: undefined },
    { TOUROKU_URL: 'https://script.google.com.example.net/macros/s/a/exec' },
    { TOUROKU_URL: 'https://example.net/?https://script.google.com/macros/s/a/exec' },
  ]) {
    const { 状態, 送った } = await 頼む(環境(足す));
    assert.deepEqual([状態, 送った.length], [404, 0]);
  }
});

test('形の違う頼み・出どころの無い頼みは、数える前に断る', async () => {
  const env = 環境();
  for (const 体 of [
    'こわれた',
    'null',
    '[]',
    {},
    { ...頼み, メール: 'a@b' },
    { ...頼み, メール: 'a@b.jp,c@d.jp' },
    { ...頼み, メール: 'a@b.jp\nBcc: c@d.jp' },
    { ...頼み, メール: ['a@b.jp'] },
    { ...頼み, 団体名: '' },
    { ...頼み, 団体名: 'あ'.repeat(101) },
    { ...頼み, 余り: 'x'.repeat(5000) },
  ])
    assert.equal((await 頼む(env, { 体 })).状態, 400, JSON.stringify(体).slice(0, 60));
  assert.equal((await 頼む(env, { 元: '' })).状態, 403);
  assert.equal((await 頼む(env, { method: 'GET' })).状態, 405);
  assert.equal(env.KAIZEN_DB.表.size, 0);
});

test('同じアドレスは 1 日 5 通まで。別のアドレスは通る', async () => {
  const env = 環境();
  for (let i = 0; i < 一日の数.アドレス; i++) assert.equal((await 頼む(env)).状態, 200);
  const 六つ目 = await 頼む(env, { 体: { ...頼み, メール: 'BU@school.ac.jp' }, 通信元: '2.2.2.2' });
  assert.deepEqual([六つ目.状態, 六つ目.中身.結果, 六つ目.送った.length], [429, '今日はもう', 0]);
  assert.equal((await 頼む(env, { 体: { ...頼み, メール: 'hoka@school.ac.jp' } })).状態, 200);
});

test('同じ通信元・全体の 1 日の数を越えたら「送れない」（アプリは前の道で送る）', async () => {
  const env = 環境();
  for (let i = 0; i < 一日の数.通信元; i++) assert.equal((await 頼む(env, { 体: { ...頼み, メール: `a${i}@b.jp` } })).状態, 200);
  assert.equal((await 頼む(env, { 体: { ...頼み, メール: 'z@b.jp' } })).中身.結果, '送れない');
  const 少ない = 環境({ TOUROKU_DAILY: '2' });
  const 順 = [];
  for (let i = 0; i < 3; i++)
    順.push((await 頼む(少ない, { 体: { ...頼み, メール: `a${i}@b.jp` }, 通信元: `3.3.3.${i}` })).中身.結果);
  assert.deepEqual(順, ['送った', '送った', '送れない']);
});

test('D1 には、アドレスも通信元もそのまま書かない。送れなかった数は残す', async () => {
  const env = 環境();
  await 頼む(env, { 返事: new Error('落ちた') });
  const 鍵たち = [...env.KAIZEN_DB.表.keys()];
  assert.doesNotMatch(鍵たち.join(' '), /school|1\.1\.1\.1/);
  assert.deepEqual(
    鍵たち.filter((x) => x.startsWith('touroku|')),
    ['touroku|2026-12-27|全体', 'touroku|2026-12-27|だめ']
  );
});

test('Apps Script が転んだ・断った・数えられないときは「送れない」', async () => {
  for (const 返事 of [new Error('つながらない'), '<html>エラー</html>', { 結果: 'だめ', 訳: '合言葉が違う' }, {}])
    assert.deepEqual((await 頼む(環境(), { 返事 })).中身, { 結果: '送れない' });
  const { 状態, 送った } = await 頼む(環境({ KAIZEN_DB: 偽のDB({ 壊れた: true }) }));
  assert.deepEqual([状態, 送った.length], [503, 0]);
});

test('送れなかった回は、同じアドレスの 1 日 5 通に数えない（届いていないのに「届いているメールのリンクを」と出さない）', async () => {
  const env = 環境();
  for (let i = 0; i < 一日の数.アドレス + 2; i++)
    assert.equal((await 頼む(env, { 返事: { 結果: 'だめ' }, 通信元: `4.4.4.${i}` })).中身.結果, '送れない', `${i + 1} 回目`);
  // 全体の数を使い切った日も同じ
  const 満杯 = 環境({ TOUROKU_DAILY: '1' });
  await 頼む(満杯, { 体: { ...頼み, メール: 'saki@b.jp' } });
  for (let i = 0; i < 一日の数.アドレス + 2; i++)
    assert.equal((await 頼む(満杯, { 通信元: `5.5.5.${i}` })).中身.結果, '送れない', `${i + 1} 回目`);
});

test('送っていないと分かった回は、全体の 1 日の数にも入れない（故障が直ったその日に、残りが無くなっている）', async () => {
  const env = 環境({ TOUROKU_DAILY: '2' });
  const 送る = (i, 返事) => 頼む(env, { 体: { ...頼み, メール: `b${i}@b.jp` }, 通信元: `6.6.6.${i}`, 返事 });
  for (let i = 0; i < 5; i++) assert.equal((await 送る(i, { 結果: 'だめ', 訳: 'リンクを作れない' })).中身.結果, '送れない');
  assert.equal(env.KAIZEN_DB.表.get('touroku|2026-12-27|全体'), 0);
  assert.equal(env.KAIZEN_DB.表.get('touroku|2026-12-27|だめ'), 5);
  assert.equal((await 送る(8, { 結果: '送った' })).中身.結果, '送った');
  // 返事が来なかった回は、送れているかもしれないので数えたまま（窓口の Gmail の 100 通を守る）
  assert.equal((await 送る(9, new Error('時間切れ'))).中身.結果, '送れない');
  assert.equal(env.KAIZEN_DB.表.get('touroku|2026-12-27|全体'), 2);
});

test('見本の住所（検査で使う）には送らない', async () => {
  for (const メール of ['a@example.com', 'a@x.example.jp', 'a@emulator.invalid', 'a@b.test'])
    assert.equal((await 頼む(環境(), { 体: { ...頼み, メール } })).送った.length, 0, メール);
  assert.equal((await 頼む(環境(), { 体: { ...頼み, メール: 'a@myexample.com' } })).送った.length, 1);
});

test('回数・App Check の印で断る', async () => {
  assert.equal((await 頼む(環境(), { 回数に収まるか: async () => false })).中身.結果, '続けすぎ');
  const 印なし = await 頼む(環境(), { 印で止めるか: async () => true });
  assert.deepEqual([印なし.状態, 印なし.中身.印, 印なし.送った.length], [401, 'appcheck', 0]);
});

test('運営者が登録を止めている間は送らない。終わりを過ぎた・ほかの止めなら送る', async () => {
  const 今 = Date.UTC(2026, 11, 28, 3);
  const 見る = async (止め) => (await 頼む(環境({ KAIZEN_DB: 偽のDB({ 止め }) }))).中身.結果;
  assert.equal(await 見る({ 登録: { まで: null } }), '止め');
  assert.equal(await 見る({ 登録: { まで: 今 + 1000 } }), '止め');
  assert.equal(await 見る({ 登録: { まで: 今 - 1000 } }), '送った');
  assert.equal(await 見る({ 登録: null, 写真: { まで: null } }), '送った');
  assert.equal(await 見る(null), '送った');
});

test('使い捨てのアドレスは断る（親のドメインも見る）。一覧を読めなければ通す', async () => {
  const 組 = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify']
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', 組.privateKey)).toString('base64');
  const 鍵 = {
    type: 'service_account',
    project_id: 'kyudoscoremanager',
    client_email: 'a@b.iam.gserviceaccount.com',
    private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n`,
  };
  const 試す = async (メール, 一覧の状態 = 200) => {
    let 送った = 0;
    const { 中身 } = await 頼む(環境({ FIREBASE_SA_KEYS: JSON.stringify(鍵) }), {
      体: { ...頼み, メール },
      送る: async (url, 中) => {
        if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
        if (url === 送り先) return (送った++, new Response(JSON.stringify({ 結果: '送った' })));
        const { documents } = JSON.parse(中.body);
        return new Response(
          JSON.stringify(documents.map((d) => (d.endsWith('/sute-mail.dev') ? { found: { name: d } } : { missing: d }))),
          { status: 一覧の状態 }
        );
      },
    });
    return [中身.結果, 送った];
  };
  assert.deepEqual(await 試す('a@sute-mail.dev'), ['使い捨て', 0]);
  assert.deepEqual(await 試す('a@mail.sute-mail.dev'), ['使い捨て', 0]);
  assert.deepEqual(await 試す('a@school.ac.jp'), ['送った', 1]);
  assert.deepEqual(await 試す('a@sute-mail.dev', 500), ['送った', 1]);
});

test('中継の入り口：証が無くても受け、よその出どころは断り、本番は印が無ければ断る', async () => {
  const env = {
    ...環境(),
    FIREBASE_PROJECT_IDS: 'kyudoscoremanager',
    ALLOWED_ORIGINS: 元,
    APPCHECK_MODE: 'enforce',
    APPCHECK_SKIP_PROJECTS: '',
  };
  const 呼ぶ = (出どころ) =>
    中継.fetch(
      new Request('https://c/touroku', { method: 'POST', headers: { Origin: 出どころ }, body: JSON.stringify(頼み) }),
      env,
      { waitUntil() {} }
    );
  const 印なし = await 呼ぶ(元);
  assert.deepEqual([印なし.status, (await 印なし.json()).印], [401, 'appcheck']);
  assert.equal(印なし.headers.get('Access-Control-Allow-Origin'), 元);
  assert.equal((await 呼ぶ('https://example.net')).status, 403);
  delete env.TOUROKU_URL;
  assert.equal((await 呼ぶ(元)).status, 404);
});

// ── 送る側（apps-script/touroku.gs）。Google の部品は偽物
const 台本 = fs.readFileSync(new URL('../apps-script/touroku.gs', import.meta.url), 'utf8');
const リンク = 'https://kyudoscoremanager-stg.web.app/?apiKey=k&mode=signIn&oobCode=HIMITSU&lang=ja';
function 動かす({ 残り = 100, 返り = { oobLink: リンク }, 状態 = 200, 送れない = false } = {}) {
  const 出 = { 便: [], 頼んだ: [], ログ: [], 控え: new Map([['合言葉', 'aikotoba']]) };
  const 口 = (x) => 出.ログ.push(String(x));
  const 場 = vm.createContext({
    console: { log: 口, warn: 口, error: 口 },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => 出.控え.get(k) ?? null,
        setProperty: (k, v) => 出.控え.set(k, v),
      }),
    },
    Utilities: { getUuid: () => 'uuid-', formatDate: () => '2026-12-28' },
    MailApp: {
      getRemainingDailyQuota: () => 残り,
      sendEmail: (便) => {
        if (送れない && !便.subject.startsWith('【運営】')) throw new Error(`Invalid email: ${便.to}`);
        出.便.push(便);
      },
    },
    ScriptApp: { getOAuthToken: () => 'SCRIPT-TOKEN' },
    UrlFetchApp: {
      fetch: (url, 中) => {
        出.頼んだ.push({ url, ...中 });
        return { getContentText: () => JSON.stringify(返り), getResponseCode: () => 状態 };
      },
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (字) => ({ 字, setMimeType: () => ({ 字 }) }) },
  });
  vm.runInContext(台本, 場);
  出.呼ぶ = (体) =>
    JSON.parse(場.doPost({ postData: { contents: typeof 体 === 'string' ? 体 : JSON.stringify(体) } }).字);
  出.場 = 場;
  return 出;
}
const 渡す = { 合言葉: 'aikotoba', ...頼み, 元: 'https://kyudoscoremanager-stg.web.app' };

test('Apps Script：リンクを作って、リンクはメールにだけ書く', () => {
  const 出 = 動かす();
  const 返り = 出.呼ぶ(渡す);
  assert.deepEqual(返り, { 結果: '送った' });
  const [頼んだ] = 出.頼んだ;
  assert.equal(頼んだ.url, 'https://identitytoolkit.googleapis.com/v1/projects/kyudoscoremanager-stg/accounts:sendOobCode');
  const 中身 = JSON.parse(頼んだ.payload);
  assert.deepEqual(
    [中身.requestType, 中身.email, 中身.returnOobLink, 中身.canHandleCodeInApp],
    ['EMAIL_SIGNIN', 'bu@school.ac.jp', true, true]
  );
  const 戻り先 = new URL(中身.continueUrl);
  assert.equal(戻り先.origin, 渡す.元);
  assert.deepEqual(Object.fromEntries(戻り先.searchParams), {
    touroku: '1',
    d: '○○弓道部',
    s: '大学',
    e: 'bu@school.ac.jp',
  });
  const [便] = 出.便;
  assert.deepEqual([便.to, 便.name], ['bu@school.ac.jp', '弓道部的中ノート']);
  assert.ok(便.body.includes(リンク) && 便.htmlBody.includes('oobCode=HIMITSU') && 便.body.includes('「○○弓道部」'));
  assert.doesNotMatch(JSON.stringify([返り, 出.ログ]), /HIMITSU|SCRIPT-TOKEN/);
});

test('Apps Script：合言葉が違う・まだ無い・戻り先が違う・壊れた体では、作らず送らない', () => {
  for (const 体 of [
    { ...渡す, 合言葉: 'chigau' },
    { ...渡す, 合言葉: undefined },
    { ...渡す, 元: 'https://example.net' },
    'こわれた',
    'null',
  ]) {
    const 出 = 動かす();
    assert.equal(出.呼ぶ(体).結果, 'だめ');
    assert.equal(出.頼んだ.length + 出.便.length, 0);
  }
  const 初め = 動かす();
  初め.控え.clear();
  assert.equal(初め.呼ぶ({ ...渡す, 合言葉: null }).結果, 'だめ');
  assert.equal(初め.呼ぶ({ ...渡す, 合言葉: undefined }).結果, 'だめ');
});

test('Apps Script：団体名に住所や HTML を書いても、メールで人を誘えない', () => {
  for (const 団体名 of ['当選 https://warui.example', 'warui.com を見て', 'a@b']) {
    const 出 = 動かす();
    出.呼ぶ({ ...渡す, 団体名 });
    assert.ok(!出.便[0].body.includes(団体名) && !出.便[0].htmlBody.includes(団体名), 団体名);
  }
  const 出 = 動かす();
  出.呼ぶ({ ...渡す, 団体名: '<b>部</b>&"' });
  assert.doesNotMatch(出.便[0].htmlBody, /<b>/);
  const 印 = 動かす();
  印.呼ぶ({ ...渡す, 団体名: 'A＆B<i>部' });
  assert.ok(印.便[0].htmlBody.includes('A＆B&#60;i&#62;部'));
});

test('Apps Script：残りが少ない・作れない・送れないことは、窓口へ 1 日 1 通だけ知らせる', () => {
  const 少ない = 動かす({ 残り: 20 });
  少ない.呼ぶ(渡す);
  少ない.呼ぶ(渡す);
  assert.equal(少ない.便.filter((x) => x.subject.startsWith('【運営】')).length, 1);
  assert.equal(少ない.便.length, 3);

  const 役割なし = 動かす({ 状態: 403, 返り: { error: { status: 'PERMISSION_DENIED', message: 'PERMISSION_DENIED : a@b.jp' } } });
  assert.deepEqual(役割なし.呼ぶ(渡す), { 結果: 'だめ', 訳: 'リンクを作れない 403 PERMISSION_DENIED PERMISSION_DENIED' });
  assert.equal(役割なし.便.length, 1);

  const 変なアドレス = 動かす({ 状態: 400, 返り: { error: { status: 'INVALID_ARGUMENT', message: 'INVALID_EMAIL' } } });
  assert.equal(変なアドレス.呼ぶ(渡す).結果, 'だめ');
  assert.equal(変なアドレス.便.length, 0, '入れた人の側の誤りを、故障として知らせた');

  const 断られた = 動かす({ 送れない: true });
  const 返り = 断られた.呼ぶ(渡す);
  assert.deepEqual(返り, { 結果: 'だめ', 訳: '送れない' });
  assert.equal(動かす({ 残り: 0 }).呼ぶ(渡す).訳, '今日の数を使い切った');
});

test('Apps Script：最初の 1 回で合言葉を作り、2 回目は替えない。合言葉はログに出さない', () => {
  const 出 = 動かす();
  出.控え.clear();
  出.場.初めに一度だけ();
  const 合言葉 = 出.控え.get('合言葉');
  assert.equal(合言葉, 'uuid-uuid-');
  出.場.Utilities.getUuid = () => 'betsu';
  出.場.初めに一度だけ();
  assert.equal(出.控え.get('合言葉'), 合言葉);
  assert.doesNotMatch(出.ログ.join('\n'), /uuid-/);
  出.場.試しに窓口へ送る();
  assert.doesNotMatch(出.ログ.join('\n'), /HIMITSU/);
});
