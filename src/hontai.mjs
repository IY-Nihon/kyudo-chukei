/**
 * Gemini の中継。
 *
 * ■ なぜ
 *   アプリ（Expo Web）に Gemini の鍵を持たせると、配った束から鍵が抜ける。
 *   鍵はここ（Worker の secret）だけに置き、アプリは Firebase のログインの証
 *   （ID トークン）を付けて呼ぶ。証が本物で、この団体の企画のものなら通す。
 *
 * ■ 受けるもの
 *   Gemini の REST と同じ道と体：
 *     POST /v1beta/models/{model}:generateContent
 *     POST /v1beta/models/{model}:streamGenerateContent?alt=sse
 *     GET  /v1beta/models
 *     POST /v1beta/decisions … Gemini Decision 2（予備は 1。写真への問いに確率で答える。記録表の書き方の見分け。2026-12-15）。
 *                              模型は 判定の模型 だけ・入力と問いの数に上限（判定の体を確かめる）。だめなら 判定の予備 へ（判定の候補）
 *   体は写真の base64 を抜いた骨（体の骨）だけ字にして見て、そのまま Gemini へ流す（写真は大きく、無料枠の CPU を食う）。
 *   ほかの道：
 *     GET  / ・/health … 生きているか（鍵の数は出さない）
 *     GET  /shirase … 運営からの印（アプリに出す帯・止めている AI・お知らせ。src/unei.mjs）
 *     POST /kaisu … 画面ごとの回数（だれが、は残さない。src/kaisu.mjs）
 *     POST /hozon・PUT /hozon/photo/{id}/{番} … アプリの改善のための保存（src/hozon.mjs）
 *     POST /touroku … 団体の登録のメール（src/touroku.mjs）
 *     POST /kojin … 部員のログイン（src/kojin.mjs）    POST /kanri … 管理者の合言葉（src/kanri.mjs）
 *     POST /jibun … 部員（自分）の記録（src/jibun.mjs） POST /enchou … ライブのリンクの期限（src/enchou.mjs）
 *     POST /akashi … 前の個人ID の所属の証を消す（src/akashi.mjs）
 *
 * ■ 確かめること（Gemini の道）
 *   1. 出どころ（Origin）が ALLOWED_ORIGINS にある（ブラウザから呼ぶ前提）
 *   2. Authorization: Bearer <Firebase ID トークン> が本物（Google の公開鍵で署名を検める。
 *      有効期限内、aud が FIREBASE_PROJECT_IDS のどれか、iss がその企画）
 *   3. 模型が ALLOWED_MODELS にある
 *   4. 通してよい人か（確認の済んだ団体の持ち主か、所属の証のある部員。通してよい人かと団体）
 *   5. 回数：人ごと（RATE）・全員（RATE_ALL）・1 日（src/ichinichi.mjs）
 *   6. App Check の印（APPCHECK_MODE が enforce のとき。wrangler.toml では本番・検証とも enforce）
 *   7. 体に、アプリが使わない道具や cachedContent が無い（中継しない体か）
 *   8. 運営者が止めていない（src/unei.mjs。止めているなら 503。1 日の上限・試す順・有料の鍵も、ここで決めた値が効く）
 *
 * ■ 鍵
 *   GEMINI_API_KEY（1つ）と GEMINI_API_KEYS（, 区切りで何個でも）を合わせて使う。
 *   呼ぶたびに次の鍵から始め（回し持ち。起きて最初の 1 回だけくじ）、その鍵が 429（上限）や 403（止められた）
 *   なら次の鍵で同じ体をもう一度送る。全部だめなら最後の返事をそのまま返す。
 *
 * ■ 混んでいるとき・遅いとき（模型の切り替え。上流へ送る）
 *   模型ごとに枠も混み具合も別なので、混んでいる（503）・どの鍵も上限（429）・答えが遅い（待ちの上限）
 *   ときは、連鎖（MODEL_CHAIN・MODEL_CHAIN_STREAM）の次の模型へ同じ体を送る。
 *   最後の模型が 503 のときだけ、2・4・8 秒待って 3 回まで送り直す（鍵も次のものに替える）。
 *   それでもだめなら 503 をそのまま返し、アプリがもう少し待ってもう一度呼ぶ。
 *   （1.5・3 秒の 2 回では足りず、配信した日にまた 503 が使う人まで届いた。2026-09-20）
 */

import { 時間つきfetch } from './matsu.mjs';
import { 同時に送る, 分の上限か, 断られた鍵を書く } from './douji.mjs';
import { 保存を受ける, 古い保存を消す, 文の上限 } from './hozon.mjs';
import { 部員を確かめる } from './kojin.mjs';
import { 管理者を確かめる } from './kanri.mjs';
import { 自分の記録を返す } from './jibun.mjs';
import { 一日の枠に収まるか, 有料で送ってよいか, 古い一日の数を消す } from './ichinichi.mjs';
import { 期限を延ばす } from './enchou.mjs';
import { 登録のメールを受ける } from './touroku.mjs';
import { 古い証を消す } from './akashi.mjs';
import { 順番の口, 見込みを出す, 既定の1分の上限 } from './junban-keisan.mjs';
import { 鍵の置き場を作る, 署名を確かめる, 印を確かめる, 印を強いるか } from './kagi.mjs';
import {
  設定を読む,
  印を作る,
  止めているか,
  止めの中身,
  効く環境,
  団体を止めているか,
  部員を止めているか,
  部員を選んでいるか,
} from './unei.mjs';
import { 回数を受ける, 古い回数を消す } from './kaisu.mjs';

const 公開鍵の場所 =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const 上流 = 'https://generativelanguage.googleapis.com';
/** 団体ID として受ける形（見出し X-Kyudo-Group・名簿から見つけた団体） */
const 団体の形 = /^[0-9A-Za-z_-]{1,64}$/;

/**
 * サービスアカウントで読み書きする道。どれも 人ごとの回数 → App Check の印 → 本体 の順に確かめる。
 * 通してよい人か（Gemini の道の守り）は見ない。呼べる人かは、それぞれの本体が確かめる。
 *   印 … 回数を数える鍵の頭（道ごとに別の枠にする）  数え … wrangler.toml の [[ratelimits]] の名
 */
const 別の道たち = {
  // 管理者の合言葉（2026-11-14）。持ち主かは、その人の証で団体の private を読めるかで確かめる。まちがいの数は団体ごとに数える。
  // 端末の App Check の印も渡す（その人の証で Firestore を読むときに添える。強いていると、無ければ断られる）
  '/kanri': {
    印: '管理:',
    数え: 'RATE_KOJIN',
    呼びすぎ: '呼びすぎです。1 分ほど待ってからお試しください',
    する: (request, env, 本人, 証, 待たずに) =>
      管理者を確かめる(request, env, 本人, 証, {
        印: request.headers.get('X-Firebase-AppCheck') || '',
        待たずに,
      }),
  },
  // 部員（自分）の記録（2026-11-19 本人）。記録を直接読めない役の個人ログインに、その人の行だけを渡す。
  // 全部を取るときは続けて呼ぶので、枠は 1 分 120 回
  '/jibun': {
    印: '自分:',
    数え: 'RATE_JIBUN',
    呼びすぎ: '呼びすぎです。少し待ってからお試しください',
    する: (request, env, 本人) => 自分の記録を返す(request, env, 本人),
  },
  // ライブのリンクの期限を延ばす（2026-11-26）
  '/enchou': {
    印: '延長:',
    数え: 'RATE_KOJIN',
    呼びすぎ: '呼びすぎです。1 分ほど待ってからお試しください',
    する: (request, env, 本人) => 期限を延ばす(request, env, 本人),
  },
  // 個人ID を替えた人の、前の ID の所属の証を消す（2026-12-06 本人「追い出す」）
  '/akashi': {
    印: '証:',
    数え: 'RATE_KOJIN',
    呼びすぎ: '呼びすぎです。1 分ほど待ってからお試しください',
    する: (request, env, 本人) => 古い証を消す(request, env, 本人),
  },
};

/** ログインの証の公開鍵（控えに無い番号での取り直しは 1 分に 1 回まで。src/kagi.mjs） */
const 証の鍵を選ぶ = 鍵の置き場を作る(公開鍵の場所);
/**
 * 次に使う Gemini の鍵の番号（Worker の生きている間だけ。回し持ちの起点）。
 * 始まりはくじで決める：Worker は使われないと消え、起きるたびに 0 から始めると 1 本目の鍵に頼みが偏る（12/17）。
 * くじは外側では引けない（Workers の決まり）ので、最初の頼みのときに引く。
 */
let 次の鍵 = -1;
/** 呼ぶたびに次の鍵。初めの 1 回だけくじ */
export function 始めの鍵を選ぶ(本数, くじ = Math.random) {
  if (次の鍵 < 0) 次の鍵 = Math.floor(くじ() * 本数);
  const 番 = 次の鍵 % 本数;
  次の鍵 = (番 + 1) % 本数;
  return 番;
}
/**
 * 全部の鍵が 429（上限）だった模型と、その控えの期限（Worker の生きている間だけ）。
 * 枠が切れた模型は、期限まで飛ばして次の模型へ移る（鍵 7 つを毎回なめると、それだけで 20 秒以上待たされる。
 * 2026-09-30、3.8・3.7 の枠が切れた日に、3.6 が混むたびに写真の読み取りが止まった）
 */
const 枠切れ = new Map();
/** 枠切れの控えを持つ長さ（ms）。1 分あたりの上限なら数分で戻る。1 日の上限なら次の日まで、また試すだけ */
export const 枠切れの控え = 5 * 60 * 1000;
/** 枠切れの控えを空にする（検査で、前のテストの控えを引き継がないため） */
export function 枠切れを忘れる() {
  枠切れ.clear();
  遅い模型.clear();
}

/**
 * 待ちの上限で打ち切った模型と、その控えの期限（流し読みと生成で別に持つ）。
 * 2026-10-18 深夜：AI チャットで 3.8・3.7 が続けて答えず、毎回 25 秒ずつ打ち切ってから 3.6 に回り、
 * 1 問に 54 秒・続けた問いも 33 秒かかった（中継の記録 chukei_calls）。一度打ち切った模型は、しばらく後ろへ回す
 */
const 遅い模型 = new Map();
/** 遅い模型を後ろへ回しておく長さ（ms） */
export const 遅いの控え = 3 * 60 * 1000;

/** 503（混んでいる）のとき、送り直す前に待つ長さ（ms）。並びの数だけ送り直す */
export const 混みの待ち = [2000, 4000, 8000];

/**
 * 1 回の頼みで上流へ送る回数の上限（12/3 本人 ⑥）。鍵 7 つ × 模型 4 つに混みの待ちを足すと 30 回を超えうる。
 * Workers の 1 回の呼び出しで外へ出せる数（無料枠は 50）と、使う人の待ち時間を抑える。超えたら、いまの返事を返す
 */
export const 送る上限 = 25;

/**
 * 最初の答えを待つ長さの上限（ms）。次の模型があるときだけ、これを過ぎたら打ち切って次へ移る。
 * 2026-10-13：3.6 が混んで 3.8 に回り、その 3.8 が答えないまま 130〜150 秒たって Cloudflare に切られた（524）。
 * AI チャット（流し読み）は最初の塊まで、写真の読み取りは答え全部まで（3.6 で 20〜35 秒、遅い日で 60 秒）
 */
// 2026-10-19：流し読みは 25 秒 → 15 秒。本番の 3.8 の最初の塊は 66 回で中央 3 秒・95% 12 秒・最長 22 秒。
// 答えない日は 25 秒待っても来ず、その分だけ待たせていた
export const 待ちの上限 = { 流し読み: 15000, 生成: 45000 };
/**
 * 次の模型へ移るまでに使ってよい長さ（ms）。次の模型があるときの待ちの上限は、この残りから 5 秒引いた長さまでに縮める
 * （最後の模型を試す前に使い切らないため）。最後の模型そのものは、これでは打ち切らない（下の 一回の上限。2026-11-20 本人）
 */
export const 全体の締め切り = 95000;
/**
 * 1 回の呼び出し（中継から Google への fetch）で答えの頭を待つ長さの上限（ms）。最後の模型にも付ける。
 * Cloudflare は 1 回の呼び出しが 100 秒たっても答えの頭が来ないと 524 を返す（全体の長さではない。全体で 178 秒かかっても
 * 最後の 1 回が 100 秒以内なら答えは届き、使われていた。2026-11-20 の AI のログ）。その手前で打ち切って「締め切り」の 503 を返す
 */
export const 一回の上限 = 95000;

export default {
  async fetch(request, env, ctx) {
    const 受けた時刻 = Date.now();
    const 出どころ = request.headers.get('Origin') || '';
    const 許す出どころ = 出どころを選ぶ(出どころ, env.ALLOWED_ORIGINS);
    const 待たずに = (約束) => (ctx && ctx.waitUntil ? ctx.waitUntil(約束) : 約束);

    if (request.method === 'OPTIONS') {
      // 先触れ（preflight）。出どころが違えば CORS の頭を付けずに返す＝ブラウザが止める
      return new Response(null, { status: 204, headers: CORSの頭(許す出どころ) });
    }

    const url = new URL(request.url);
    if (url.pathname === '/' || url.pathname === '/health') {
      // 鍵の数は出さない。誰でも呼べる道なので、上限まで使い切るのに何回要るかが読めてしまう。
      // 置いた数は wrangler tail の「鍵 3/7」で確かめる
      return 答える({ ok: true, 何: 'kyudo-gemini-chukei' }, 200, 許す出どころ);
    }
    // 運営からの印。ログインの前の画面にも帯を出すので、証は見ない（誰に見せてもよいものだけを入れる）。
    // 読めないときは 503。アプリは前に読めた印のまま動く
    if (url.pathname === '/shirase' && request.method === 'GET') {
      const 設定 = await 設定を読む(env, { 待たずに });
      return 設定.読めた
        ? 答える(印を作る(設定), 200, 許す出どころ, { 'Cache-Control': 'max-age=60' })
        : 答える({ error: 'いまは読めません' }, 503, 許す出どころ);
    }
    // 画面ごとの回数。裏に回るときに投げっぱなしで届くので、証は付かない。数えても捨てても 204
    if (url.pathname === '/kaisu' && request.method === 'POST') {
      const 通信元 = request.headers.get('CF-Connecting-IP') || '';
      if (許す出どころ && (await 回数に収まるか({ sub: 通信元 }, env.RATE_KAISU)))
        await 回数を受ける(request, env).catch((e) => console.warn('画面の回数を書けませんでした', e));
      return new Response(null, { status: 204, headers: CORSの頭(許す出どころ) });
    }

    // 1. 出どころ
    if (出どころ && !許す出どころ) return 答える({ error: '出どころが許可されていません' }, 403, null);

    // 改善のための保存は、大きすぎる体を読む前に断る（Content-Length で先に。文字の上限 256KB）
    if (url.pathname === '/hozon' && Number(request.headers.get('Content-Length') || 0) > 文の上限)
      return 答える({ error: '大きすぎます' }, 413, 許す出どころ);

    // 団体の登録のメール（src/touroku.mjs）。ログインの前なので証は無い。App Check の印と出どころ・回数で守る
    if (url.pathname === '/touroku') {
      const 企画 = env.FIREBASE_PROJECT_IDS.split(',')[0].trim();
      const 結果 = await 登録のメールを受ける(request, env, {
        元: 許す出どころ,
        企画,
        回数に収まるか,
        印で止めるか: async () =>
          印を強いるか(env, 企画) &&
          (await 印を確かめる(request.headers.get('X-Firebase-AppCheck'), 企画).catch(() => 'bad')) !== 'ok',
      });
      return 答える(結果.中身, 結果.状態, 許す出どころ);
    }

    // 2. 証
    const 証 = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!証) return 答える({ error: 'ログインの証がありません' }, 401, 許す出どころ);
    let 本人;
    try {
      本人 = await 証を確かめる(
        証,
        env.FIREBASE_PROJECT_IDS.split(',').map((s) => s.trim())
      );
    } catch (e) {
      return 答える(
        { error: 'ログインの証が正しくありません', 訳: String((e && e.message) || e) },
        401,
        許す出どころ
      );
    }

    // App Check の印（アプリが X-Firebase-AppCheck に付ける）。APPCHECK_MODE が enforce なら、無い・正しくないものを断る
    //（wrangler.toml は本番・検証とも enforce。検証は APPCHECK_SKIP_PROJECTS で外している）。enforce でなければ数えるだけ
    //（呼んだ記録の appcheck）。ほかの前ぶれと同時に確かめる
    const 印の約束 = 印を確かめる(request.headers.get('X-Firebase-AppCheck'), 本人.aud).catch(() => 'bad');
    const 印で止めるか = async () => 印を強いるか(env, 本人.aud) && (await 印の約束) !== 'ok';
    // AI の道では Gemini の誤りの形（error.message）で返す。アプリの部品（SDK）は、字だけの error を読めず文が落ちるので、
    // ログインし直しても直らないのに「ログインし直して」と案内していた（12/31）
    const 印で断る = (AIの道 = false) => {
      const 文 = 'この端末の確かめに失敗しました。ブラウザを新しくして読み込み直してください';
      return 答える(
        { error: AIの道 ? { code: 401, status: 'UNAUTHENTICATED', message: 文 } : 文, 印: 'appcheck' },
        401,
        許す出どころ
      );
    };

    // 部員のログインの確かめ（src/kojin.mjs）。所属の証を書く前なので、通してよい人かは見ない
    if (url.pathname === '/kojin') {
      const 結果 = await 部員を確かめる(request, env, 本人, {
        印の様子: await 印の約束,
        回数に収まるか,
        待たずに,
      });
      return 答える(結果.中身, 結果.状態, 許す出どころ);
    }

    // サービスアカウントで読み書きする道（上の 別の道たち）
    const 別の道 = Object.hasOwn(別の道たち, url.pathname) ? 別の道たち[url.pathname] : null;
    if (別の道) {
      if (!(await 回数に収まるか({ sub: 別の道.印 + 本人.sub }, env[別の道.数え])))
        return 答える({ error: 別の道.呼びすぎ }, 429, 許す出どころ);
      if (await 印で止めるか()) return 印で断る();
      const 結果 = await 別の道.する(request, env, 本人, 証, 待たずに);
      return 答える(結果.中身, 結果.状態, 許す出どころ);
    }

    // 2b. 通してよい人か（確認の済んだ団体の持ち主か、所属の証のある部員だけ。2026-11-03）。
    // アプリは入っている団体を X-Kyudo-Group に付ける。付いていれば Firestore を 1 回読むだけで決まる（下の 通してよい人か）
    const 通すの約束 = 通してよい人かと団体(本人, 証, {
      団体: request.headers.get('X-Kyudo-Group') || '',
      印: request.headers.get('X-Firebase-AppCheck') || '',
      env,
      待たずに,
    });

    // 改善のための保存（src/hozon.mjs）。回数の上限は Gemini の中継とは別に数える。
    // 同じ上限を使うと、写真を読むたびに保存の 1〜6 回ぶん Gemini の枠が減り、
    // AI チャットが「呼びすぎ」で断られやすくなる（2026-09-26）
    if (url.pathname === '/hozon' || url.pathname.startsWith('/hozon/')) {
      const [{ 通す }, 収まる] = await Promise.all([通すの約束, 回数に収まるか(本人, env.RATE_HOZON)]);
      if (!通す)
        return 答える(
          { error: 'この機能は、団体または個人でログインした人だけが使えます' },
          403,
          許す出どころ
        );
      if (!収まる)
        return 答える({ error: '呼びすぎです。少し待ってからもう一度お試しください' }, 429, 許す出どころ);
      if (await 印で止めるか()) return 印で断る();
      const 結果 = await 保存を受ける(request, url, env, 本人);
      return 答える(結果.中身, 結果.状態, 許す出どころ);
    }

    // 3. 道と模型（体を読む前に決まる）
    const 道 = 上流の道にする(
      url,
      env.ALLOWED_MODELS.split(',').map((s) => s.trim())
    );
    const 判定か = 道 === 判定の道;
    if (!道 || (判定か && request.method !== 'POST')) {
      await 通すの約束.catch(() => {});
      return 答える({ error: 'この道は中継しません' }, 404, 許す出どころ);
    }
    const 流し読みか = /:streamGenerateContent$/.test(道);

    // 4. 前ぶれを同時に進める（2026-11-04）。前は 通してよいか（米国の Firestore を 2 回続けて読む）→ 回数 → 体を受け取る →
    // 直近に答えた模型（D1）を 1 つずつ待っていた。写真では体の受け取りの間にほかが済む
    const 体の約束 =
      request.method === 'GET' || request.method === 'HEAD'
        ? Promise.resolve(undefined)
        : request.arrayBuffer();
    const 模型の種 = 道の種(道);
    const 模型の約束 = Promise.all([直近の答え(env, 模型の種), 最近打ち切った模型たち(env, 模型の種)]);
    // 運営者が決めた設定（src/unei.mjs。投げない）。止める・試す順・1 日の上限・有料の鍵
    const 設定の約束 = 設定を読む(env, { 待たずに });
    // 回数。人ごとは前ぶれと同時に数える（数えられるのはその人の枠だけ）。全員合わせての回数は、通してよい人と
    // 分かってから数える（2026-11-07 のレビュー。同時に数えると、断られる匿名の口座を作り替えて呼び続けるだけで
    // 全員の枠が埋まり、みなが「混み合っています」になった）
    const [{ 通す, 団体: 通した団体 }, 人で] = await Promise.all([
      通すの約束,
      回数に収まるか(本人, env.RATE),
    ]);
    if (!通す) {
      体の約束.catch(() => {});
      return 答える({ error: 'この機能は、団体または個人でログインした人だけが使えます' }, 403, 許す出どころ);
    }
    if (!人で)
      return 答える({ error: '呼びすぎです。少し待ってからもう一度お試しください' }, 429, 許す出どころ);
    if (!(await 回数に収まるか({ sub: '全員' }, env.RATE_ALL)))
      return 答える(
        { error: 'ただいまAIが混み合っています。しばらく待ってからもう一度お試しください' },
        429,
        許す出どころ
      );
    if (await 印で止めるか()) return 印で断る(true);
    const 設定 = await 設定の約束;
    // 運営者が、この団体かこの人の AI を止めている（src/unei.mjs の 相手）。1 日の回数にも数えない
    const 端末の印 = request.headers.get('X-Firebase-AppCheck') || '';
    if (await 相手を止めているか(設定, 通した団体, 本人, 本人として読む(本人, 証, 端末の印))) {
      体の約束.catch(() => {});
      return 答える(止めの中身({ まで: null }), 503, 許す出どころ);
    }
    const 効くenv = 効く環境(env, 設定, 通した団体);

    // 上流へ。鍵はここで付ける。体は読み解かないが、鍵を替えて送り直せるよう一度手元に置く
    const 鍵たち = 鍵の一覧(env);
    if (!鍵たち.length) return 答える({ error: '中継に鍵が置かれていません' }, 500, 許す出どころ);
    const 種 = request.headers.get('Content-Type');
    const 依頼者 = request.headers.get('x-goog-api-client');
    let 体 = await 体の約束;
    // 体を字にするのは 1 回だけ（写真では大きく、無料枠の CPU 10ms を食う）。写真の base64 は抜いて字にする
    //（体の骨。2026-11-28：1〜3MB の写真を丸ごと字にして作り直すと、検証用の中継が CPU の上限で 503 を返した）。
    // 前は 4MB を超える体と、種が JSON でない体は字にせず、下の見張り（中継しない体か）を素通りしていた（12/3 の点検）。
    // 今は種と大きさによらず骨を作り、写真を抜いたあとの字が 4MB を超える体は見ずに断る（アプリの体は写真を抜けば
    // 数十〜数百 KB。字にする量に上限があるので CPU も守れる）
    const 骨 = 体 && 体.byteLength ? 体の骨(体, 骨の字の上限) : null;
    if (骨 && 骨.大きすぎ) return 答える({ error: '送る中身が大きすぎます' }, 413, 許す出どころ);
    const 体の字 = 骨 ? 骨.字 : null;
    // 写真を預かる（判定だけ。12/18 本人「うん」：立ち順の 2 回目からは写真を送り直さない）
    const 預け = 判定か ? request.headers.get('X-Kyudo-Azuke') || '' : '';
    let 預けたid = '';
    if (預け && 預け.startsWith('id:') && 体) {
      const 写真 = await 預かりを出す(本人.sub, 預け.slice(3));
      if (!写真) return 答える({ error: '預かった写真がありません', 預かり: 'なし' }, 409, 許す出どころ);
      const 差した = 預かりを差す(new Uint8Array(体), 写真);
      if (!差した) return 答える({ error: '預かった写真を入れる所がありません' }, 400, 許す出どころ);
      体 = 差した;
    } else if (預け === 'put' && 体) {
      const 写真 = 写真を抜き出す(new Uint8Array(体));
      if (写真) 預けたid = await 預かる(本人.sub, 写真).catch(() => '');
    }
    // アプリが使わない道具（Google 検索など）と cachedContent は送らない（S3）
    const 断る訳 = 判定か ? 判定の体を確かめる(体の字) : 中継しない体か(体の字);
    if (断る訳) return 答える({ error: 断る訳 }, 400, 許す出どころ);
    // 上流へ。模型の切り替え・鍵の回し持ち・混んだときの待ちは 上流へ送る（検査できるよう外に出してある）
    const 送り始め = Date.now();
    // AI チャット（流し読みで systemInstruction のあるもの）は、連鎖の先頭の新しい模型から試す。
    // 写真の読み取りは流し読みでも頼んだ模型（3.6）から（3.8・3.7 は写真で 100 秒を超えた）
    const チャットか = !判定か && 指示文があるか(体の字);
    const 何 = チャットか ? 'チャット' : '写真';
    // 運営者が止めている。上流へは送らず、呼んだ記録にも書かない（AI の失敗ではない）
    const 止め = 止めているか(設定, 何);
    if (止め) return 答える(止めの中身(止め), 503, 許す出どころ);
    // 試験で「その模型そのものの答え」を見たいときは、X-Kyudo-No-Chain: 1 を付けると切り替えない
    const 切り替えない = !!request.headers.get('X-Kyudo-No-Chain');
    const 連鎖 = チャットか ? env.MODEL_CHAIN_STREAM : env.MODEL_CHAIN;
    // 運営者が順を決めていれば、その順だけを使う（決めた候補）。判定と、切り替えない頼みには効かない
    const 順 = 判定か || 切り替えない ? null : 設定.順[何];
    const 決めた = 決めた候補(道, 順, 連鎖);
    // 判定は Decision 2 から、だめなら予備の Decision 1（12/17 本人）。いつもこの順（下の 並べる で入れ替えない）
    let 候補 = 判定か
      ? // 問いの多い頼み（立ち順）は予備の Decision 1 へ移らない（12/18：上限で 1 へ移り、測っていない模型で読んで外れが増えた。
        // 断られたらアプリが今の読み方で読む）
        判定の候補(切り替えない || 判定の問いの数(体の字) > 判定の大きい問い ? null : 体)
      : 決めた || 候補の模型たち(道, 切り替えない ? '' : 連鎖, チャットか);
    // 直近に答えた模型から試し、遅いを覚える長さ（6 時間）の間に打ち切った模型は後ろへ（並べる。2026-11-20 本人「並びを自動で直す」）
    if (候補.length > 1 && !判定か) {
      const [答え, 遅い表] = await 模型の約束;
      候補 = 決めた ? 決めた順に並べる(決めた, 順, 答え, 遅い表, !チャットか) : 並べる(候補, 答え, 遅い表);
    } else 模型の約束.catch(() => {});
    // 写真の読み取り（チャット・判定でなく、模型を固定しない頼み）は、MODEL_CHAIN_FIRST の模型を頼まれた模型より前に置く。
    // 直近に答えた模型を先に回す（並べる）より前（12/20 本人「helium を先にする順にして」）
    if (!判定か && !チャットか && !切り替えない && !決めた && 候補.length > 1)
      候補 = 先頭の模型を置く(候補, String(env.MODEL_CHAIN_FIRST || '').trim());
    // 判定は順番待ち（src/junban.mjs。12/19 本人）。鍵ごとの直近 1 分の量を数え、空きのある鍵を押さえて送る。
    // どの鍵も埋まっていれば、待つ長さ（ミリ秒）を付けて 429 を返す（アプリが待って送り直すか、今の読み方へ替える）
    const 順番 = 判定か ? 順番の口(env) : null;
    const 判定の上限 = Number(env.DECISION_TPM) > 0 ? Number(env.DECISION_TPM) : 既定の1分の上限;
    let 押さえ = null;
    if (順番) {
      押さえ = await 順番.押さえる({
        見込み: 見込みを出す(体の字),
        鍵の数: 鍵たち.length,
        上限: 判定の上限,
        始めの鍵: 始めの鍵を選ぶ(鍵たち.length),
        id: crypto.randomUUID(),
      });
      if (押さえ && 押さえ.待ち > 0) {
        console.log(`判定の順番待ち ${押さえ.待ち}ms`);
        return 答える(
          { error: 'AI が混み合っています。順番を待ってください', 待ち: 押さえ.待ち },
          429,
          許す出どころ
        );
      }
    }
    // 1 日の回数の上限（src/ichinichi.mjs）。返事は Gemini の 1 日の枠切れと同じ形にする。アプリは
    // 「PerDayPerProject」で 1 日の上限と見分け、送り直さずに「夕方に戻ります」と知らせる
    // 数えるのは、通した団体（見出しの団体か、見出しが無い・形が違うときは名簿から見つけた団体）。見出しの字のまま数えると、
    // 形の違う字を付けるだけで団体の上限を抜けられた（12/31）
    // 数えるのは上流へ送る直前（2027-01-02）。前は受けてすぐ数えたので、順番待ちの 429・預かりが切れた 409・止めている
    // あいだの 503 のように AI を使わずに断った分も、その人の 1 日の回数から減り、アプリが送り直すとまた減った
    const 一日 = await 一日の枠に収まるか(効くenv, {
      企画: 本人.aud,
      人: 本人.sub,
      団体: 通した団体,
    });
    if (!一日.収まる) {
      // 押さえた鍵は使わないので、空けて返す
      if (順番 && 押さえ && Number.isInteger(押さえ.鍵))
        待たずに(順番.直す({ 鍵: 押さえ.鍵, id: 押さえ.id, 量: 0 }));
      console.log(`1 日の上限（${一日.越えた}）`);
      return 答える(
        {
          error: {
            code: 429,
            status: 'RESOURCE_EXHAUSTED',
            message: `今日のAIの利用上限に達しました（中継の 1 日の上限・${一日.越えた}。PerDayPerProject）`,
          },
        },
        429,
        許す出どころ
      );
    }
    const 前ぶれ = 送り始め - 受けた時刻;
    // 上流へ送る前に「受けた」行を書く（状態 0）。答えが来たらその行に結果を書き足す。待っている途中で使う人が
    // 閉じると実体ごと止まり、前は答えのあとに書いていたので、いちばん遅かった呼び出しほど記録に残らなかった
    //（2026-11-28 本人）。waitUntil に預けるので、閉じられても書き終わる
    const 受けた行 = env.KAIZEN_DB
      ? 受けた記録を書く(env, { 企画: 本人.aud, 道, 前ぶれ }).catch((e) => {
          console.warn('受けた記録を書けませんでした', e);
          return null;
        })
      : Promise.resolve(null);
    待たずに(受けた行);
    // 呼んだ記録を残す（待たない。書けなくても答えは返す）。受けた行があれば書き足し、書けていなければ 1 行足す
    const 記録を残す = (結果, 書けないとき) => {
      if (!env.KAIZEN_DB) return;
      待たずに(
        Promise.all([受けた行, 印の約束.catch(() => '')])
          .then(([行, 印の様子]) => {
            const 記録 = { 企画: 本人.aud, 道, 前ぶれ, 印: 印の様子, ...結果 };
            return 行 ? 呼んだ記録を書き足す(env, 行, 記録) : 呼んだ記録を残す(env, 記録);
          })
          .catch((e) => console.warn(書けないとき, e))
      );
    };
    // AI チャットは、CHAT_DOUJI があれば 2 つの模型に同時に聞く（src/douji.mjs。2026-12-24 本人。いまは検証環境だけ）
    // 写真の読み取り（記録表・立ち順・予定表）も SHASHIN_DOUJI があれば同じ（2026-12-24 本人「うん測って」）。
    // 前は helium が答えないと 45 秒待ってから 3.6 に聞き、足し算で 1 分を超えていた。
    // 運営者が順を決めていれば、その上から同じ数だけに聞く
    const いつもの同時 =
      判定か || 切り替えない ? [] : 決めた模型たち(道, チャットか ? env.CHAT_DOUJI : env.SHASHIN_DOUJI);
    const 同時の候補 = 決めた ? 決めた.slice(0, いつもの同時.length) : いつもの同時;
    const 最後の有料 = チャットか ? env.CHAT_PAID_MODEL : env.SHASHIN_PAID_MODEL;
    const 断られた鍵 = (番, 返り) => 待たずに(断られた鍵を書く(env, 番, 返り).catch(() => {}));
    // 模型ごとの体は 1 回だけ作る（写真は 1〜3MB あり、送り直すたびに作ると CPU の上限に近づく。12/24）
    const 模型の体 = new Map();
    const 体を作る = (一つ) => {
      if (!模型の体.has(一つ.模型))
        模型の体.set(
          一つ.模型,
          段で考える模型[一つ.模型]
            ? 段で考える体(体, 段で考える模型[一つ.模型], 体の字)
            : チャットか || 一つ.模型 === 道の模型(道)
              ? チャットの考えを絞る(体, 一つ.模型, 一つ.道)
              : 考えない体(体, 一つ.道, 体の字)
        );
      return 模型の体.get(一つ.模型);
    };
    const 送り = 同時の候補.length
      ? await 同時に送って控える({
          候補: 同時の候補,
          鍵たち,
          始めの鍵: 始めの鍵を選ぶ(鍵たち.length),
          // 無料の鍵が全部枠切れのときだけ、有料の鍵で 1 つの模型に（CHAT_PAID_MODEL。無ければ使わない）
          有料: 最後の有料
            ? {
                候補: 決めた模型たち(道, 最後の有料)[0],
                鍵たち: String(効くenv.GEMINI_PAID_KEYS || '')
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean),
                // 1 日の回数の上限は AI チャットだけ（写真は 12/20 から上限なしで有料の鍵を使っている）
                ...(チャットか ? { 送ってよいか: () => 有料で送ってよいか(効くenv) } : {}),
              }
            : null,
          送り直す訳,
          締め切りの返事,
          ...(チャットか ? {} : { 全体の上限: 全体の締め切り }),
          断られた鍵,
          一回送る: async (一つ, 鍵, signal) => {
            const 頭 = new Headers({ 'x-goog-api-key': 鍵 });
            if (種) 頭.set('Content-Type', 種);
            if (依頼者) 頭.set('x-goog-api-client', 依頼者);
            const 返り = await fetch(上流 + 一つ.道 + (通す問い(url.searchParams)), {
              method: request.method,
              headers: 頭,
              signal,
              body: 体を作る(一つ),
            });
            return 流れの先頭を見る(返り, 一つ.道);
          },
        })
      : await 上流へ送る({
          候補,
          ...(判定か ? { 待ちの上限: 判定の待ちを決める(判定の問いの数(体の字)), 遅いを覚えない: true } : {}),
          頼んだ模型: 道の模型(道) || undefined,
          鍵たち,
          // チャットは、この道では有料の鍵を使わない（この道は、有料の 1 日の回数を数えない。運営者が順に PAID_MODELS の模型を
          // 足したときも、X-Kyudo-No-Chain で模型を名指ししたときも。12/31）
          有料の鍵たち: チャットか
            ? []
            : String(効くenv.GEMINI_PAID_KEYS || '')
                .split(',')
                .map((x) => x.trim())
                .filter(Boolean),
          有料の模型: String(env.PAID_MODELS || '')
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
          始めの鍵: 押さえ && Number.isInteger(押さえ.鍵) ? 押さえ.鍵 : 始めの鍵を選ぶ(鍵たち.length),
          search: 通す問い(url.searchParams),
          method: request.method,
          体,
          // 写真の base64 を抜いた字（考えない体で、もう一度字にしない）
          骨の字: 体の字,
          種,
          依頼者,
          断られた鍵,
          // 打ち切った模型を D1 に書く（6 時間後ろへ回す。どの実体からも読む）。待たない
          打ち切りを書く: (模型) => 待たずに(打ち切った模型を書く(env, 模型の種, 模型).catch(() => {})),
        });
    if (送り.つながらない) {
      // つながらなかった呼び出しも記録に残す（前は「受けた」行が状態 0 のまま残り、途中で閉じた呼び出しと
      // 見分けられなかった。12/3 の点検）。返す状態と同じ 502 で書く
      記録を残す(
        {
          使った模型: 送り.使った模型 || '',
          状態: 502,
          先頭まで: Date.now() - 送り始め,
          送った回数: 送り.送った回数 || 0,
          混んだ: 送り.混んだ || 0,
          遅かった: 送り.遅かった || 0,
          断られた: 送り.断られた,
        },
        'つながらなかった記録を残せませんでした'
      );
      return 答える({ error: 'Gemini につながりませんでした', 訳: 送り.訳 }, 502, 許す出どころ);
    }
    const { 返事, 使った, 使った模型, 混んだ } = 送り;
    // 順番待ちの数を直す：答えたら実際の量（usage）と使った鍵へ。どの鍵も断った（429）なら押さえた鍵は埋まった
    if (順番 && 押さえ && Number.isInteger(押さえ.鍵)) {
      if (返事 && 返事.status === 429) 待たずに(順番.埋まった({ 鍵: 押さえ.鍵, 上限: 判定の上限 }));
      else if (返事 && 返事.ok)
        待たずに(
          返事
            .clone()
            .json()
            .then((j) => {
              const 量 = Number(j && j.usage && j.usage.total_tokens);
              return 順番.直す({ 鍵: 押さえ.鍵, id: 押さえ.id, 量, 使った鍵: 使った });
            })
            .catch(() => {})
        );
      if (返事 && 返事.ok && 使った !== 押さえ.鍵)
        待たずに(順番.埋まった({ 鍵: 押さえ.鍵, 上限: 判定の上限 }));
    }
    // そのまま返す（流し読み（SSE）もこのままで通る）
    const 出す頭 = new Headers(返事.headers);
    for (const [k, v] of Object.entries(CORSの頭(許す出どころ))) 出す頭.set(k, v);
    出す頭.delete('content-security-policy');
    if (預けたid) 出す頭.set('X-Kyudo-Azuke-Id', 預けたid);
    // どの鍵で答えたかは返事に載せない（載せると、鍵の数と回し方が外から読める）。
    // 運用者は wrangler tail で見る
    // 答えの最初の塊が来るまでの時間（流し読みは先頭を見てから返すので、文字が出始めるまでの時間）
    const 先頭まで = Date.now() - 送り始め;
    const 印の様子 = await 印の約束;
    console.log(
      `鍵 ${使った + 1}/${鍵たち.length} ${使った模型 || '-'} ${返事.status}${混んだ ? ` 混み${混んだ}` : ''} 前ぶれ${前ぶれ}ms ${先頭まで}ms 送った${送り.送った回数}${送り.遅かった ? ` 打ち切り${送り.遅かった}` : ''} 印${印の様子}`
    );
    // 答えた模型を実体の中でも控える（次の呼び出しで D1 を読まずに済む）
    if (返事.status === 200 && 使った模型) 答えた模型を控える(模型の種, 使った模型);
    // 遅いときにどこで詰まったか後から見られるよう、1 回ごとに残す
    記録を残す(
      {
        使った模型,
        状態: 返事.status,
        先頭まで,
        送った回数: 送り.送った回数,
        混んだ,
        遅かった: 送り.遅かった || 0,
        答えた鍵: 送り.答えた鍵,
        断られた: 送り.断られた,
      },
      '呼んだ記録を残せませんでした'
    );
    return new Response(返事.body, { status: 返事.status, headers: 出す頭 });
  },

  // 定時の処理（wrangler.toml の [triggers]）。1 時間ごとの見回り（見回りの時刻。本番だけ）と、
  // 毎日 3:17 JST の片付け（呼んだ記録・通してよいかの控え・1 日の数・画面ごとの回数・1 年を過ぎた改善のための保存）
  scheduled(event, env, ctx) {
    if (event && event.cron === 見回りの時刻) {
      ctx.waitUntil(
        見回る(env).then(
          (結果) => console.log('見回り', JSON.stringify(結果)),
          (e) => console.warn('見回りできませんでした', e)
        )
      );
      return;
    }
    ctx.waitUntil(古い呼んだ記録を消す(env).catch((e) => console.error('古い呼んだ記録を消せませんでした', e)));
    ctx.waitUntil(古い控えを消す(env).catch((e) => console.error('古い通してよいかの控えを消せませんでした', e)));
    ctx.waitUntil(古い一日の数を消す(env).catch((e) => console.error('古い1 日の数を消せませんでした', e)));
    ctx.waitUntil(古い回数を消す(env).catch((e) => console.error('古い画面ごとの回数を消せませんでした', e)));
    ctx.waitUntil(
      古い保存を消す(env).then(
        (数) => console.log(`古い保存を ${数} 件消しました`),
        (e) => console.error('古い保存を消せませんでした', e)
      )
    );
  },
};

/**
 * 体に指示文（systemInstruction）があるか。あれば AI チャットとして扱う（写真・予定表・名簿の読み取りは使わない）。
 * 前は "systemInstruction": の字だけを流し読みで探していたので、空白を挟む・字を逃がす・下線の名（どれも上流では
 * 同じに読まれる）・流し読みでない頼みにすると写真とみなし、チャットの止めと有料の 1 日の回数を抜けられた（2027-01-01）
 * @param {string|null} 文 体の字（写真の base64 を抜いたもの）
 */
export function 指示文があるか(文) {
  if (!文) return false;
  if (/"system(I|_i)nstruction"\s*:/.test(文)) return true;
  if (!/\\u[0-9a-fA-F]{4}/.test(文)) return false;
  try {
    const 体 = JSON.parse(文);
    return !!体 && typeof 体 === 'object' && ('systemInstruction' in 体 || 'system_instruction' in 体);
  } catch {
    return false; // 逃がした字があるのに読み解けない体は、中継しない体か が先に断っている
  }
}

/**
 * 中継しない体なら、その訳を返す。通すなら null（2026-11-21・別の AI の点検の S3）。
 *
 * アプリが送るのは、写真の読み取り（generationConfig と写真）・出欠の読み取り・AI チャット（systemInstruction と
 * functionDeclarations の道具）だけで、Google 検索・コードの実行・URL の読み込みなどの道具や、置いておいた中身
 * （cachedContent）は使わない。アプリと関係の無い使い方で鍵の枠（課金のある鍵なら料金）を食わせないよう断る。
 * REST は snake_case（google_search・cached_content）も受けるので、どちらの書き方も見る。
 * 体は骨（写真の base64 を抜いた字）で見る。体が無いとき（GET など）は null が来る。
 * @param {string|null} 文 体の字
 * @returns {string|null}
 */
export function 中継しない体か(文) {
  if (文 === null || 文 === undefined) return null;
  // 文の中の引用符は \" と書かれるので、"tools": のような検索は本物の項目だけに当たる（写真の base64 に引用符は無い）。
  // 項目の名は、名と : の間に空白を挟んでも（"tools" :）、字を逃がして書いても（"tools"）、JSON としては同じに
  // 読まれる。前はどちらも素通りしていた（12/3 の点検）。空白は許して探し、逃がした字があるときは読み解いて確かめる
  if (!/"(tools|cachedContent|cached_content)"\s*:/.test(文) && !/\\u[0-9a-fA-F]{4}/.test(文)) return null;
  let 体;
  try {
    体 = JSON.parse(文);
  } catch {
    // 見張る項目や逃がした字があるのに読み解けない体は断る。読み方の緩い上流なら通るかもしれないので、
    // 通さない側に倒す（アプリの体は必ず読み解ける）
    return '中身の形が違います';
  }
  if (!体 || typeof 体 !== 'object') return null;
  if ('cachedContent' in 体 || 'cached_content' in 体) return 'この中身（cachedContent）は中継しません';
  if (体.tools !== undefined) {
    if (!Array.isArray(体.tools)) return '道具の形が違います';
    for (const 道具 of 体.tools) {
      if (!道具 || typeof 道具 !== 'object' || Object.keys(道具).some((k) => k !== 'functionDeclarations'))
        return '中継する道具は functionDeclarations だけです';
    }
  }
  return null;
}

/** 使える鍵の並び。GEMINI_API_KEY（1つ）と GEMINI_API_KEYS（, 区切り）を合わせ、重複は落とす */
function 鍵の一覧(env) {
  const 全部 = [env.GEMINI_API_KEY, ...String(env.GEMINI_API_KEYS || '').split(',')]
    .map((s) => (s || '').trim())
    .filter(Boolean);
  return [...new Set(全部)];
}

/**
 * 送り直すべき返事なら、その訳を返す。送り直さないなら null。
 *   '鍵' … その鍵ではだめで、別の鍵なら通るかもしれない
 *           429 … この鍵の上限（分・日）
 *           403 … この鍵が止められている／権限が無い
 *           400 で「API key」と言われた … この鍵が無効
 *   '混み' … 503（模型が混んでいる）・500・502・504（上流の一時の不調）。少し待てば通ることが多い
 * 普通の 400（体がおかしい）や 404 は何度送っても同じなので送り直さない
 * @param {{status:number, clone:() => {text:() => Promise<string>}}} 返事
 * @returns {Promise<'鍵'|'混み'|null>}
 */
export async function 送り直す訳(返事) {
  // 402 … 有料の鍵の前払いが尽きた（12/20）
  if (返事.status === 429 || 返事.status === 403 || 返事.status === 401 || 返事.status === 402) return '鍵';
  // 500・502・504 も上流の一時の不調として、混み（503）と同じに扱う（次の模型へ。最後の模型なら待って送り直す。
  // 12/3 本人 ⑥。前は 503 だけで、500 などはそのままアプリへ返していた）
  if (返事.status === 503 || 返事.status === 500 || 返事.status === 502 || 返事.status === 504) return '混み';
  if (返事.status === 400) {
    // 体は読むと無くなるので、写しから読む
    const 文 = await 返事
      .clone()
      .text()
      .catch(() => '');
    return /API key|API_KEY_INVALID/i.test(文) ? '鍵' : null;
  }
  return null;
}

/** 断りの返事の写し。読まないままの写しを残すと、元の体を捨てる（cancel）のがいつまでも終わらない */
const 読み終えた写し = async (返事) =>
  new Response(
    await 返事
      .clone()
      .text()
      .catch(() => ''),
    { status: 返事.status }
  );

/** 前払いの残高が尽きた・月に使ってよい額に届いた、の 429 の文。「billing」はふつうの上限の文にも入っているので見ない */
const 支払いの文 = /spend(?:ing)?\s*cap|prepay|credits? (?:is|are|have been)?\s*depleted/i;
/**
 * 鍵のせいで断られたとき（送り直す訳 が '鍵'）、記録に残す印「鍵の番号:模型:訳」。使えなくなった鍵を見つけるため（2026-12-23）。
 * ふつうの上限（429）は、時間がたてば戻るので残さない。402 と、支払いの文の 429 は「支払い」
 * @returns {Promise<string[]>} 残すものが無ければ空
 */
async function 断りの印(返事, 鍵, 模型) {
  const 上限か = 返事.status === 429;
  const 払い =
    返事.status === 402 ||
    (上限か &&
      支払いの文.test(
        await 返事
          .clone()
          .text()
          .catch(() => '')
      ));
  return 上限か && !払い ? [] : [`${鍵}:${模型}:${払い ? '支払い' : 返事.status}`];
}

/** 同時に送る（src/douji.mjs）に、どの鍵で答え・どの鍵が断られたかの番号を足す（上流へ送る の返りと同じ形） */
async function 同時に送って控える(注文) {
  const 名 = new WeakMap();
  const 断られた = [];
  const 有料の鍵たち = (注文.有料 && 注文.有料.鍵たち) || [];
  const 送り = await 同時に送る({
    ...注文,
    一回送る: async (一つ, 鍵, signal) => {
      const 返り = await 注文.一回送る(一つ, 鍵, signal);
      const 番 = 注文.鍵たち.indexOf(鍵);
      const どれ = 番 >= 0 ? String(番 + 1) : `有${有料の鍵たち.indexOf(鍵) + 1}`;
      名.set(返り, どれ);
      if ((await 送り直す訳(返り)) === '鍵') 断られた.push(...(await 断りの印(返り, どれ, 一つ.模型)));
      return 返り;
    },
  });
  return { ...送り, 答えた鍵: (送り.返事.status === 200 && 名.get(送り.返事)) || '', 断られた };
}

/**
 * 人（証の sub）ごとの回数の上限に収まるか。上限の仕組みが無ければ通す（守りが1つ減るだけ）。
 * 数え は使う上限（Gemini の中継は env.RATE、保存は env.RATE_HOZON）。既定で片方へ寄せない
 * （寄せると、保存の上限を置いていないときに Gemini の枠を減らす）
 */
export async function 回数に収まるか(本人, 数え) {
  if (!数え || !本人.sub) return true;
  try {
    const { success } = await 数え.limit({ key: 本人.sub });
    return !!success;
  } catch {
    // 上限の仕組みが転んでも、Gemini の中継は止めない
    return true;
  }
}

/** 許された出どころなら、その文字列を返す（無ければ null） */
function 出どころを選ぶ(出どころ, 一覧) {
  if (!出どころ) return null;
  const 許す = (一覧 || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return 許す.includes(出どころ) ? 出どころ : null;
}

function CORSの頭(出どころ) {
  if (!出どころ) return {};
  return {
    'Access-Control-Allow-Origin': 出どころ,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Allow-Headers':
      'Authorization, Content-Type, x-goog-api-key, x-goog-api-client, X-Kyudo-No-Chain, X-Kyudo-Group, X-Firebase-AppCheck, X-Kyudo-Azuke',
    'Access-Control-Expose-Headers': 'X-Kyudo-Azuke-Id',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function 答える(中身, 状態, 出どころ, 見出し = {}) {
  return new Response(JSON.stringify(中身), {
    status: 状態,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORSの頭(出どころ), ...見出し },
  });
}

/**
 * 受ける道の中で思いがけない誤りが出ても、アプリが読める形の 500 を返す（2027-01-01）。前は Cloudflare の誤りの頁（1101）が
 * CORS の頭なしで返り、アプリには通信の誤り（電波）に見えていた。訳は返事に載せず、記録（wrangler tail・Workers Logs）に残す
 * @param {(request: Request, env: any, ctx: any) => Promise<Response>} 受ける
 */
export const 落ちても返す = (受ける) => async (request, env, ctx) => {
  try {
    return await 受ける(request, env, ctx);
  } catch (誤り) {
    console.error('中継で思いがけない誤り', new URL(request.url).pathname, 誤り);
    return 答える(
      { error: '中継で不具合が起きました。少し待ってからもう一度お試しください' },
      500,
      出どころを選ぶ(request.headers.get('Origin') || '', (env && env.ALLOWED_ORIGINS) || '')
    );
  }
};

/**
 * 受けた道を、上流の道に直す。許した形だけ通す。
 *   /v1beta/models                              … 模型の一覧（GET）
 *   /v1beta/models/{model}:generateContent      … 生成（POST）
 *   /v1beta/models/{model}:streamGenerateContent… 流し読み（POST）
 * SDK は /v1beta/models/gemini-3.6-flash:generateContent の形で呼ぶ
 */
function 上流の道にする(url, 許す模型) {
  const 道 = url.pathname;
  if (道 === '/v1beta/models' || 道 === '/v1/models' || 道 === 判定の道) return 道;
  const m = 道.match(/^\/(v1beta|v1)\/models\/([^/:]+):(generateContent|streamGenerateContent)$/);
  if (!m) return null;
  const 模型 = m[2];
  if (!許す模型.includes(模型)) return null;
  return 道;
}

/** Gemini Decision の道と、通す模型（2026-12-15。記録表の書き方を見分ける）。既定は 2・予備は 1（12/17 本人） */
export const 判定の道 = '/v1beta/decisions';
export const 判定の模型 = 'gemini-decision-2';
export const 判定の予備 = 'gemini-decision-1';
/** 既定の模型を待つ長さ（ミリ秒）。過ぎたら予備へ移る。アプリが待つのは全部で 6 秒（src/ocr/kakikata.js） */
export const 判定の待ち = 3500;
/** 1 回に送ってよい入力（字・写真）と問いの数。記録表の書き方は写真 1 枚・問い 1。
 *  立ち順の読み取り（アプリの src/ocr/tachijunDecision.js。12/18・今は検証環境だけ）は写真 1 枚に、名簿の人ごとに 8 問（1 回目。100 人で 800 問。Decision の上限は 1,000） */
export const 判定の上限 = { 入力: 40, 問い: 1000 };
/** 問いが多い頼み（立ち順）は既定の模型を長く待つ（大きな問いは 2〜6 秒かかり、3.5 秒で予備の 1 へ移ると、測っていない模型で読む） */
export const 判定の大きい問い = 40;
export const 判定の長い待ち = 20000;
/** 頼みの問いの数から、既定の模型を待つ長さを決める */
export function 判定の待ちを決める(問いの数) {
  return 問いの数 > 判定の大きい問い ? 判定の長い待ち : 判定の待ち;
}
/** 判定の体の問いの数（読めなければ 0） */
export function 判定の問いの数(文) {
  try {
    const 体 = JSON.parse(文);
    return 体 && 体.questions && typeof 体.questions === 'object' ? Object.keys(体.questions).length : 0;
  } catch {
    return 0;
  }
}

/**
 * 住所の「?」より後ろのうち、上流へ渡すもの。アプリが使うのは alt=sse（流し読み）だけ。
 * そのまま渡すと、?key=… で利用者の鍵が混ざり、上流の断り（400）をこちらの鍵の不良と取り違えて、
 * 模型を 5 分休ませたり有料の鍵へ回したりした（2027-01-02）
 * @param {URLSearchParams} 問い
 */
export const 通す問い = (問い) => (問い.get('alt') === 'sse' ? '?alt=sse' : '');

/**
 * 体の "model" の名を予備に替える。写真（1〜3MB）は字にせず、バイトのまま写す（無料枠の CPU は 10 ミリ秒。2027-01-02）。
 * 形は 判定の体を確かめる が見たあとなので、"model" は体のいちばん外にある
 */
function 模型の名を替える(体) {
  const 元 = バイトに(体);
  const 印 = new TextEncoder().encode('"model"');
  const 名の形 = /^("model"\s*:\s*")(?:models\/)?gemini-decision-2"/;
  for (let から = 0; ; ) {
    const i = バイトの場所(元, 印, から);
    if (i < 0) return 体;
    const 合う = new TextDecoder().decode(元.subarray(i, i + 200)).match(名の形);
    // 前の部分は ASCII だけなので、字の数とバイトの数は同じ
    if (合う) return つなぐ(元.subarray(0, i), `${合う[1]}${判定の予備}"`, 元.subarray(i + 合う[0].length));
    から = i + 印.length;
  }
}

/**
 * 判定の候補（既定 → 予備）。判定は模型の名が道でなく体の中にあるので、予備へ送る体は名だけ差し替える。
 * 差し替えは使うときに 1 回だけ（体は写真入りで大きいので、JSON にほどかず字のまま替える。文字列の中の「"」は
 * 「\\"」になるので、ここの形には当たらない）
 * @param {Uint8Array|ArrayBuffer|null} 体 null なら予備を付けない
 */
export function 判定の候補(体) {
  const 既定 = { 模型: 判定の模型, 道: 判定の道 };
  if (!体) return [既定];
  const 体を作る = () => 模型の名を替える(体);
  return [既定, { 模型: 判定の予備, 道: 判定の道, 体を作る }];
}

/**
 * 判定の体（写真の base64 を抜いた骨の字）を確かめる。断る訳、通すなら null。
 * 模型は 判定の模型 だけ。アプリと関係の無い大きな問い（1 回に 1,000 問まで送れる）で枠を食わせないよう、数にも上限を置く
 * @param {string|null} 文
 * @returns {string|null}
 */
export function 判定の体を確かめる(文) {
  if (文 === null || 文 === undefined) return '中身がありません';
  let 体;
  try {
    体 = JSON.parse(文);
  } catch {
    return '中身の形が違います';
  }
  if (!体 || typeof 体 !== 'object' || Array.isArray(体)) return '中身の形が違います';
  if (体.model !== 判定の模型 && 体.model !== 'models/' + 判定の模型) return 'この模型は中継しません';
  if (!Array.isArray(体.input) || !体.input.length || 体.input.length > 判定の上限.入力)
    return '入力の数が違います';
  if (!体.questions || typeof 体.questions !== 'object' || Array.isArray(体.questions))
    return '問いの形が違います';
  const 問いの数 = Object.keys(体.questions).length;
  if (!問いの数 || 問いの数 > 判定の上限.問い) return '問いの数が違います';
  return null;
}

/**
 * 上流（Gemini）へ送る。使う模型が混んでいる（503）・どの鍵も上限（429）・もう無い（404）ときは、
 * 次の模型で同じ体をもう一度送る。模型ごとに枠も混み具合も別（無料枠の上限は模型ごと：
 * 2026-09-29 に gemini-3.6-flash が 4 時間以上 503 のまま、写真の読み取りが全部止まった）。
 * 鍵は、429・403 などなら次の鍵に替える（全部だめなら次の模型へ）。最後の模型が混んでいるときだけ、
 * 待って送り直す（混みの待ち）。
 * @param {{候補:{模型:string,道:string}[], 鍵たち:string[], 始めの鍵:number, search:string, method:string,
 *   体?:ArrayBuffer|Uint8Array, 骨の字?:string|null, 頼んだ模型?:string, 種?:string|null, 依頼者?:string|null,
 *   打ち切りを書く?:(模型:string)=>void,
 *   fetch?:Function, 待つ?:(ms:number)=>Promise<void>, 今?:() => number, 待ちの上限?:number, 全体の締め切り?:number,
 *   一回の上限?:number, 送る上限?:number}} 注文 fetch から下は検査で差し替える
 */
export async function 上流へ送る(注文) {
  const { 候補, 鍵たち, search, method, 体, 種, 依頼者, 骨の字 } = 注文;
  const 送る = 注文.fetch || fetch;
  const 待つ = 注文.待つ || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let 番 = 注文.始めの鍵;
  let 返事 = null;
  let 使った = -1;
  let 使った模型 = '';
  let 混んだ = 0;
  let 送った回数 = 0;
  let 遅かった = 0;
  const 今 = 注文.今 || Date.now;
  const 始め = 今();
  const 流し読みか = 候補.length && /:streamGenerateContent$/.test(候補[0].道);
  const 一つの上限 = 注文.待ちの上限 ?? (流し読みか ? 待ちの上限.流し読み : 待ちの上限.生成);
  const 締め切り = 始め + (注文.全体の締め切り ?? 全体の締め切り);
  const 切り替えの体 = [];
  // 考えない体にしないのは、頼まれた模型だけ（先頭に回した模型が頼まれた模型とは限らない。直近に答えた模型を先頭に回す）
  const 頼んだ模型 = 注文.頼んだ模型 ?? (候補[0] && 候補[0].模型);
  const 遅いの鍵 = (模型) => (流し読みか ? '流し読み:' : '生成:') + 模型;
  const 遅いと覚える = (模型) => {
    if (!模型 || 注文.遅いを覚えない) return;
    遅い模型.set(遅いの鍵(模型), Date.now() + 遅いの控え);
    // 実体をまたいで 6 時間後ろへ回すために書く（呼んだところが渡したときだけ）
    if (typeof 注文.打ち切りを書く === 'function') 注文.打ち切りを書く(模型);
  };
  // 最後の模型の 1 回の呼び出しが、一回の上限まで待っても答えの頭が来なかった（下で 503 を返す）
  let 締め切りを過ぎた = false;
  // どの鍵へ送っているか（番号。鍵そのものは残さない）と、鍵のせいで断られたもの
  let 今の鍵 = '';
  const 断られた = [];
  // 枠切れ（429）の返事。最後に当たったのが断られる鍵（403）でも、使う人には枠切れと伝える（12/24：無料枠の使えない
  // 鍵が混ざり、アプリが「ログインしている人だけが使えます」と誤って出した）
  let 枠切れの返事 = null;
  // その返事が 1 分あたりの上限か（1 日の上限の鍵と混ざったら、待てば戻るほうを伝える。src/douji.mjs の 分の上限か）
  let 枠切れは分 = false;
  for (let 順 = 0; 順 < 候補.length; 順++) {
    const 最後の模型 = 順 === 候補.length - 1;
    使った模型 = 候補[順].模型;
    // 枠が切れたばかりの模型は飛ばす（最後の模型は、切れていても試す）
    if (!最後の模型 && 候補[順].模型 && (枠切れ.get(候補[順].模型) || 0) > Date.now()) continue;
    // さっき打ち切ったばかりの模型も飛ばす（最後の模型は試す）
    if (!最後の模型 && 候補[順].模型 && (遅い模型.get(遅いの鍵(候補[順].模型)) || 0) > Date.now()) continue;
    const 今のURL = 上流 + 候補[順].道 + search;
    // 有料の鍵（GEMINI_PAID_KEYS）は、決めた模型（PAID_MODELS）だけで使う。ほかの模型は無料の鍵のまま（2026-12-20 本人「2,3」）
    // その模型も、無料の鍵（今の番から一巡）を先に試し、有料の鍵は最後（12/20 本人「先に他のAPIのヘリウムを使って、最後に従量課金のAPI」）
    const 有料で = (注文.有料の模型 || []).includes(候補[順].模型) && (注文.有料の鍵たち || []).length > 0;
    const 並び = 有料で
      ? [...鍵たち.map((_, i) => 鍵たち[(番 + i) % 鍵たち.length]), ...注文.有料の鍵たち]
      : null;
    let 位置 = 0;
    let 鍵を替えた = 0;
    混んだ = 0;
    let 次の模型へ = false;
    for (;;) {
      const 頭 = new Headers();
      頭.set('x-goog-api-key', 並び ? 並び[位置] : 鍵たち[番]);
      今の鍵 =
        位置 < 鍵たち.length ? String(((番 + 位置) % 鍵たち.length) + 1) : `有${位置 - 鍵たち.length + 1}`;
      if (種) 頭.set('Content-Type', 種);
      if (依頼者) 頭.set('x-goog-api-client', 依頼者);
      // 上限を過ぎたら打ち切る。次の模型があれば次へ。最後の模型は 1 回の上限（95 秒）で打ち切って「締め切り」の 503 を返す
      //（前は最後の模型を打ち切らず、Gemini が答えないと 1 回の呼び出しが 100 秒を超えて Cloudflare の 524 になっていた。
      // 2026-11-17〜18 の本番。全体では打ち切らない：遅くても答えの来た写真・チャットは使われていた。11/20 本人「1 回ごとに 95 秒」）
      const 残り = 締め切り - 今();
      const 上限 = 最後の模型 ? (注文.一回の上限 ?? 一回の上限) : Math.min(一つの上限, 残り - 5000);
      if (!最後の模型 && 上限 <= 0) {
        次の模型へ = true;
        break;
      }
      const 止め = typeof AbortController !== 'undefined' ? new AbortController() : null;
      let 打ち切った = false;
      const 時計 = 止め
        ? setTimeout(() => {
            打ち切った = true;
            止め.abort();
          }, 上限)
        : null;
      try {
        送った回数++;
        返事 = await 送る(今のURL, {
          method,
          ...(止め ? { signal: 止め.signal } : {}),
          headers: 頭,
          body: (切り替えの体[順] ??= 候補[順].体を作る
            ? 候補[順].体を作る()
            : 段で考える模型[候補[順].模型]
              ? 段で考える体(体, 段で考える模型[候補[順].模型], 骨の字)
              : 候補[順].模型 !== 頼んだ模型
                ? チャットの考えを絞る(考えない体(体, 候補[順].道, 骨の字), 候補[順].模型, 候補[順].道)
                : チャットの考えを絞る(体, 候補[順].模型, 候補[順].道)),
        });
      } catch (e) {
        if (時計) clearTimeout(時計);
        if (打ち切った) {
          遅かった++;
          遅いと覚える(候補[順].模型);
          if (最後の模型) 締め切りを過ぎた = true;
          else 次の模型へ = true;
          break;
        }
        // つながらなかった（Gemini に届く前に切れた）。次の模型があれば移る（12/3 本人 ⑥。前はすぐ 502 を返していた）
        if (!最後の模型) {
          次の模型へ = true;
          break;
        }
        return {
          つながらない: true,
          訳: String((e && e.message) || e),
          使った模型: 候補[順].模型,
          混んだ,
          送った回数,
          遅かった,
          答えた鍵: '',
          断られた,
        };
      }
      使った = 番;
      返事 = await 流れの先頭を見る(返事, 候補[順].道);
      if (時計) clearTimeout(時計);
      if (打ち切った) {
        遅かった++;
        遅いと覚える(候補[順].模型);
        if (最後の模型) 締め切りを過ぎた = true;
        else 次の模型へ = true;
        if (返事 && 返事.body) await 返事.body.cancel().catch(() => {});
        break;
      }
      // 送る回数の上限に届いたら、いまの返事をそのまま返す（送り直さない）
      if (送った回数 >= (注文.送る上限 ?? 送る上限)) break;
      // 中身の無い 200 は健康とみなさない。最後の模型でなければ次の模型へ（前はそのまま返し、アプリが 1 回送り直していた）
      if (返事 && 返事.空の流れ && !最後の模型) {
        // 使わない流れはつなぎっぱなしにしない
        if (返事.body) await 返事.body.cancel().catch(() => {});
        次の模型へ = true;
        break;
      }
      const 訳 = await 送り直す訳(返事);
      if (訳 === '鍵') {
        断られた.push(...(await 断りの印(返事, 今の鍵, 候補[順].模型)));
        // 無料の鍵が（ふつうの上限でなく）断られた。訳の文も残す（kagi_kotowari。有料の鍵は番号が別なので入れない）
        if (注文.断られた鍵 && 返事.status !== 429 && !今の鍵.startsWith('有'))
          注文.断られた鍵(Number(今の鍵) - 1, await 読み終えた写し(返事));
      }
      if (返事 && 返事.status === 429 && !枠切れは分) {
        const 分 = await 分の上限か(返事);
        if (!枠切れの返事 || 分)
          枠切れの返事 = new Response(
            await 返事
              .clone()
              .text()
              .catch(() => ''),
            {
              status: 429,
              headers: { 'Content-Type': 'application/json' },
            }
          );
        枠切れは分 = 分;
      }
      if (訳 === '鍵' && 鍵を替えた < (並び || 鍵たち).length - 1) 鍵を替えた++;
      // 混んでいる：次の模型があれば待たずに移る。最後の模型なら、待って送り直す
      else if (訳 === '混み' && !最後の模型) 次の模型へ = true;
      else if (訳 === '混み' && 混んだ < 混みの待ち.length) await 待つ(混みの待ち[混んだ++]);
      // どの鍵も上限（429）、または模型が無い（404）：次の模型へ
      else if (!最後の模型 && (訳 === '鍵' || 返事.status === 404)) {
        次の模型へ = true;
        if (訳 === '鍵' && 候補[順].模型) 枠切れ.set(候補[順].模型, Date.now() + 枠切れの控え);
      } else break;
      // 使わない返事の体は捨てる（つなぎっぱなしにしない）
      if (返事.body) await 返事.body.cancel().catch(() => {});
      if (並び) 位置++;
      else 番 = (番 + 1) % 鍵たち.length;
      if (次の模型へ) break;
    }
    if (!次の模型へ) break;
  }
  // 一回の上限で打ち切った返事は体を捨てている（または返事が無い）ので、混雑と同じ形の 503 を作って返す
  if (締め切りを過ぎた) 返事 = 締め切りの返事();
  else if (
    枠切れの返事 &&
    返事 &&
    (返事.status === 403 || 返事.status === 401 || (枠切れは分 && 返事.status === 429))
  )
    返事 = 枠切れの返事;
  const 答えた鍵 = 返事 && 返事.status === 200 && !返事.空の流れ ? 今の鍵 : '';
  return { 返事, 使った, 使った模型, 混んだ, 送った回数, 遅かった, 締め切りを過ぎた, 答えた鍵, 断られた };
}

/** 見回りの定時（Cloudflare の cron。wrangler.toml の [triggers] と同じ字にする） */
export const 見回りの時刻 = '7 * * * *';
/** この間に AI チャットが答えていれば見回らない（使われている） */
export const 見回りの間 = 60 * 60 * 1000;
/** 見回りで答えの頭を待つ長さ（AI チャットの 1 つの模型の待ちの上限と同じ） */
export const 見回りの上限 = 待ちの上限.流し読み;

/**
 * 見回り（2026-11-20 本人「見回り（1 時間ごと）」。kawagame.com の加賀も 30 分ごとに短い生成で生きているかを確かめている）。
 * 直近 1 時間に AI チャット（流し読み）が答えていなければ、いま先頭に来る模型（並べる のあと）に短い問いを 1 回だけ送る。
 * 答えたら呼んだ記録に残し（直近の答え が新しくなる）、答えなければ打ち切った模型として 6 時間後ろへ回す。使う人の最初の 1 問で、
 * 答えない模型を待たせないため。1 回に送るのは 1 つの模型だけ（無料枠を 1 日に最大 24 回）。記録の企画は「見回り」
 * @param {any} env
 * @param {{fetch?: Function, 今?: () => number, 上限?: number, 鍵の番?: number}} [道具] 検査用
 */
export async function 見回る(env, 道具 = {}) {
  const 今 = 道具.今 || Date.now;
  const 送る = 道具.fetch || fetch;
  const 鍵たち = 鍵の一覧(env);
  if (!鍵たち.length || !env || !env.KAIZEN_DB) return { 見回った: false, 訳: '鍵か D1 が無い' };
  // 同時に聞く形（CHAT_DOUJI）では模型の並びを使わないので、見回っても無料枠が減るだけ（2026-12-24）
  if (env.CHAT_DOUJI) return { 見回った: false, 訳: '同時に聞く' };
  const 種 = '流し読み';
  const 答え = await 直近の答え(env, 種, 今());
  if (答え.模型 && 今() - 答え.時 < 見回りの間) return { 見回った: false, 訳: '使われている' };
  const 遅い表 = await 最近打ち切った模型たち(env, 種, 今());
  const 道 = '/v1beta/models/gemini-3.6-flash:streamGenerateContent';
  // 運営者が順を決めていれば、その 1 番目を見る（使う人の最初の 1 問と同じ相手）
  const 順 = (await 設定を読む(env, { 今: 今() })).順.チャット;
  const 決めた = 決めた候補(道, 順, env.MODEL_CHAIN_STREAM);
  const 候補 = 決めた
    ? 決めた順に並べる(決めた, 順, 答え, 遅い表, false, 今())
    : 並べる(候補の模型たち(道, env.MODEL_CHAIN_STREAM, true), 答え, 遅い表, 今());
  const 相手 = 候補[0];
  if (!相手 || !相手.模型) return { 見回った: false, 訳: '連鎖が無い' };
  const 止め = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let 打ち切った = false;
  const 時計 = 止め
    ? setTimeout(() => {
        打ち切った = true;
        止め.abort();
      }, 道具.上限 ?? 見回りの上限)
    : null;
  const 始め = 今();
  let 状態;
  let 空 = false;
  const 鍵の番 = (道具.鍵の番 ?? Math.floor(Math.random() * 鍵たち.length)) % 鍵たち.length;
  let 断られた = [];
  let 断りの写し = null;
  try {
    const 頭 = new Headers();
    頭.set('x-goog-api-key', 鍵たち[鍵の番]);
    頭.set('Content-Type', 'application/json');
    const 返り = await 送る(上流 + 相手.道 + '?alt=sse', {
      method: 'POST',
      ...(止め ? { signal: 止め.signal } : {}),
      headers: 頭,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: '「はい」とだけ答えてください' }] }],
        generationConfig: { maxOutputTokens: 16, thinkingConfig: { thinkingBudget: 0 } },
      }),
    });
    const 返事 = await 流れの先頭を見る(返り, 相手.道);
    状態 = 返事 ? 返事.status : 0;
    空 = !!(返事 && 返事.空の流れ);
    if (返事 && (await 送り直す訳(返事)) === '鍵') {
      断られた = await 断りの印(返事, String(鍵の番 + 1), 相手.模型);
      if (返事.status !== 429) 断りの写し = await 読み終えた写し(返事);
    }
    if (返事 && 返事.body) await 返事.body.cancel().catch(() => {});
  } catch {
    状態 = 0;
  } finally {
    if (時計) clearTimeout(時計);
  }
  const 先頭まで = 今() - 始め;
  const 答えた = 状態 === 200 && !空 && !打ち切った;
  if (断りの写し) await 断られた鍵を書く(env, 鍵の番, 断りの写し, 今()).catch(() => {});
  await 呼んだ記録を残す(
    env,
    {
      企画: '見回り',
      道: 相手.道,
      使った模型: 相手.模型,
      状態: 答えた ? 200 : 打ち切った ? 504 : 状態 || 502,
      先頭まで,
      送った回数: 1,
      混んだ: 0,
      遅かった: 打ち切った ? 1 : 0,
      印: '',
      前ぶれ: 0,
      答えた鍵: 答えた ? String(鍵の番 + 1) : '',
      断られた,
    },
    今()
  ).catch(() => {});
  if (答えた) 答えた模型を控える(種, 相手.模型, 今());
  else await 打ち切った模型を書く(env, 種, 相手.模型, 今()).catch(() => {});
  return { 見回った: true, 模型: 相手.模型, 答えた, 先頭まで, 状態 };
}

/**
 * 最後の模型の 1 回の呼び出しが、一回の上限（95 秒）まで待っても答えの頭が来なかったときの返事。Gemini の混雑と同じ 503 の形
 * （アプリは「ただいまAIが混み合っています」と出す）。文の「締め切り」は、アプリが送り直さない目印にもなる
 */
export function 締め切りの返事() {
  return new Response(
    JSON.stringify({
      error: {
        code: 503,
        message: '中継の締め切りまで待ちましたが、AI の答えが始まりませんでした（混み合っています）',
        status: 'UNAVAILABLE',
      },
    }),
    { status: 503, headers: { 'Content-Type': 'application/json' } }
  );
}

/**
 * 考える量が既定だと遅い模型。切り替えでここへ送る AI チャットは、考える量を チャットの考える量 に絞る。
 * 2026-10-13 の深夜に測った（3.7 は量で差が無かったので既定のまま）。3.8：既定 125 秒で打ち切り・47・17・57 秒、0 は 73・76・19 秒、1024 は 24・5・16 秒。
 * 「10秒以内に回答してください」と指示に足す案は 17・57 秒で当てにならなかったのでやめた
 */
export const 考えを絞る模型 = ['gemini-3.8-flash'];
export const チャットの考える量 = 1024;

/**
 * AI チャット（流し読みで systemInstruction のあるもの）を 考えを絞る模型 へ送るとき、考える量を絞る。
 * 依頼が自分で thinkingConfig を持っているときと、それ以外の依頼はそのまま返す。
 * @param {ArrayBuffer|Uint8Array|undefined} 体
 * @param {string} 模型
 * @param {string} 道
 */
export function チャットの考えを絞る(体, 模型, 道) {
  if (!体 || !体.byteLength || !考えを絞る模型.includes(模型) || !/:streamGenerateContent$/.test(道))
    return 体;
  const 文 = 体の骨(体).字;
  if (文.indexOf('"systemInstruction":') < 0 || 文.indexOf('"thinkingConfig":') >= 0) return 体;
  return 考える量を差す(体, チャットの考える量);
}

/**
 * 切り替え先の模型に送る体。写真の読み取り（流し読みでも JSON 出力で道具なしのもの）は、generationConfig の
 * thinkingConfig を { thinkingBudget: 0 } にする。3.8・3.7・3.5 は考える量が既定だと 100 秒を超え、
 * Cloudflare が 524 で切る（2026-09-29 に実測。3.8 は既定で 158 秒 503、考えないと 12 秒）。
 * 依頼が自分で thinkingConfig を持っているとき、流し読み（AI チャット）、JSON として読めない体は、そのまま返す。
 * @param {ArrayBuffer|Uint8Array|undefined} 体
 * @param {string} 道
 * @param {string|null} [骨の字] 体の骨の字（中継が先に作ったもの。無ければここで作る）
 */
export function 考えない体(体, 道, 骨の字) {
  if (!体 || !体.byteLength) return 体;
  // 体は写真つきで 1MB 前後になる。JSON として読み直して書き直すと、Cloudflare の CPU の上限を超えて
  // 中継が落ちた（2026-09-30。3.6 が混んで 3.8→3.7→3.5 と移るたびに、鍵の数だけ繰り返した）。
  // 2026-11-28：丸ごと字にして作り直すのも、写真が 1〜3MB だと上限に掛かった（並びを自動で直して、頼んだ 3.6 でなく
  // 3.5 を先に試すと、写真のたびにここを通る）。写真の base64 を抜いた骨で見て、バイトのまま差し込む。
  // 写真の base64 には引用符が入らず、文の中の引用符は \" と書かれるので、"tools": のような検索は本物の項目だけに当たる
  const 文 = typeof 骨の字 === 'string' ? 骨の字 : 体の骨(体).字;
  if (文.indexOf('"thinkingConfig":') >= 0) return 体;
  if (/:streamGenerateContent$/.test(道)) {
    // 流し読みは AI チャットも使う。写真の読み取り（JSON 出力で、道具・system 指示なし）だけ考えない
    if (
      文.indexOf('"tools":') >= 0 ||
      文.indexOf('"systemInstruction":') >= 0 ||
      文.indexOf('"responseMimeType":"application/json"') < 0
    )
      return 体;
  }
  return 考える量を差す(体, 0);
}

/**
 * 考える量を段（thinkingLevel）で決める模型。写真の読み取りで先頭に置く helium は low（12/20 本番の板 15 枚：
 * low 94.3%・中央 6.7 秒、minimal 93.2%・4.0 秒、medium 94.3%・12.4 秒、high 91.6%・31.6 秒）
 */
export const 段で考える模型 = { 'gemini-4-helium': 'low', 'gemini-helium': 'low' };

/**
 * 段で考える模型へ送る体。アプリの「考える量 0」（thinkingBudget 0）は段に替え、thinkingConfig が無ければ段を足す。
 * 頼んだ人がほかの量を決めているときは替えない。体に thinkingConfig があるかは骨の字で見る。体を探すと、無いときに
 * 写真の base64 を端までなめ、写しも 2 回作っていた（3MB で 4ms。CPU の上限は 10ms。12/31）
 * @param {string|null} [骨の字] 体の骨の字（中継が先に作ったもの。無ければここで作る）
 */
export function 段で考える体(体, 段, 骨の字) {
  if (!体 || !体.byteLength) return 体;
  const 段の量 = `"thinkingLevel":"${段}"`;
  const 文 = typeof 骨の字 === 'string' ? 骨の字 : 体の骨(体).字;
  if (文.indexOf('"thinkingConfig":') < 0) return 考える量を差す(体, 段の量);
  const 元 = バイトに(体);
  const 零 = new TextEncoder().encode('"thinkingConfig":{"thinkingBudget":0}');
  const i = 後ろからバイトの場所(元, 零);
  return i < 0 ? 体 : つなぐ(元.subarray(0, i), `"thinkingConfig":{${段の量}}`, 元.subarray(i + 零.length));
}

/** 決めた模型（CHAT_DOUJI・CHAT_PAID_MODEL。, 区切り）へ送る候補。アプリが頼んだ模型に関わらず、その模型の道にする */
export function 決めた模型たち(道, 名たち) {
  const m = String(道).match(
    /^(\/(?:v1beta|v1)\/models\/)[^/:]+(:(?:generateContent|streamGenerateContent))$/
  );
  if (!m) return [];
  return String(名たち || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)
    .map((模型) => ({ 模型, 道: m[1] + 模型 + m[2] }));
}

/**
 * 写真の読み取りで、頼まれた模型より前に試す模型（MODEL_CHAIN_FIRST）を置く。模型を含まない道はそのまま
 * （12/20 本人「helium を先にする順にして」）
 */
export function 先頭の模型を置く(候補, 先頭) {
  if (!先頭 || !候補.length || !候補[0].模型) return 候補;
  const 道 = 候補[0].道.replace('/models/' + 候補[0].模型 + ':', '/models/' + 先頭 + ':');
  return [{ 模型: 先頭, 道 }, ...候補.filter((x) => x.模型 !== 先頭)];
}

/** 体の generationConfig に thinkingConfig（中身：量の数か、段の字）をバイトのまま差し込む。差せない形ならそのまま返す */
function 考える量を差す(体, 量) {
  const 元 = バイトに(体);
  // 終わりの空白を飛ばして、最後が } の体だけ（JSON の物）
  let 末 = 元.length - 1;
  while (末 >= 0 && 空白か(元[末])) 末--;
  if (末 < 1 || 元[末] !== 0x7d) return 体;
  const 差す = `"thinkingConfig":{${typeof 量 === 'number' ? `"thinkingBudget":${量}` : 量}}`;
  // generationConfig は写真（contents）のあとに来るので、後ろから探す（写真の base64 をなめない）
  const i = 後ろからバイトの場所(元, 字の印.generationConfig);
  if (i >= 0) {
    const 頭 = i + 字の印.generationConfig.length;
    return つなぐ(元.subarray(0, 頭), 差す + (元[頭] === 0x7d ? '' : ','), 元.subarray(頭));
  }
  // generationConfig が無い：最後の } の前に足す。空の体（{}）はそのまま
  let 前 = 末 - 1;
  while (前 >= 0 && 空白か(元[前])) 前--;
  if (前 < 0 || 元[前] === 0x7b) return 体;
  return つなぐ(元.subarray(0, 末), ',"generationConfig":{' + 差す + '}', 元.subarray(末));
}

/** JSON の空白（空白・改行・復帰・タブ）のバイトか */
const 空白か = (b) => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;

/** ArrayBuffer も Uint8Array として見る（写さない） */
function バイトに(体) {
  return 体 instanceof Uint8Array ? 体 : new Uint8Array(体);
}

/** 探す印（引用符で始まる字）。体の中の文に出る同じ字は \" と書かれるので、本物の項目だけに当たる */
const 字の印 = {
  generationConfig: new TextEncoder().encode('"generationConfig":{'),
  data: new TextEncoder().encode('"data":"'),
};

/** バイトの並びで、印（引用符で始まる）の最初の場所。無ければ -1。引用符だけを飛び石に探す（写真の base64 は一跳びで越える） */
function バイトの場所(元, 印, から = 0) {
  let i = から;
  for (;;) {
    i = 元.indexOf(印[0], i);
    if (i < 0 || i + 印.length > 元.length) return -1;
    let 合う = true;
    for (let k = 1; k < 印.length; k++)
      if (元[i + k] !== 印[k]) {
        合う = false;
        break;
      }
    if (合う) return i;
    i++;
  }
}

/** バイトの並びで、印（引用符で始まる）の最後の場所。無ければ -1 */
function 後ろからバイトの場所(元, 印) {
  let i = 元.length - 印.length;
  while (i >= 0) {
    i = 元.lastIndexOf(印[0], i);
    if (i < 0) return -1;
    let 合う = true;
    for (let k = 1; k < 印.length; k++)
      if (元[i + k] !== 印[k]) {
        合う = false;
        break;
      }
    if (合う) return i;
    i--;
  }
  return -1;
}

/** 前・差す字・後ろを 1 つのバイトの並びにする（写真の部分は写すだけで字にしない） */
function つなぐ(前, 字, 後ろ) {
  const 中 = new TextEncoder().encode(字);
  const 出 = new Uint8Array(前.length + 中.length + 後ろ.length);
  出.set(前, 0);
  出.set(中, 前.length);
  出.set(後ろ, 前.length + 中.length);
  return 出;
}

/** 骨に残す写真の長さ。これより短い "data" はそのまま字にする（作り直しても写真が消えないよう、抜いたかを返す） */
const 骨に残す長さ = 1024;

/**
 * 体の骨：写真などの base64（"data":"…" の中身）を抜いた字。中継が体を見る（道具・指示文・考える量の有無）ためだけに使う。
 * 丸ごと字にすると、1〜3MB の写真で無料枠の CPU 10ms を食う（2026-11-28 に検証用の中継で 503）。
 * 抜いた場所は "data":"" になる。抜いたときは 抜いた が true（その字から体を作り直してはいけない）。
 * 上限（バイト）を渡すと、字にする量がそれを超えた時点でやめて 大きすぎ: true・字: null を返す（CPU を守る）
 * @param {ArrayBuffer|Uint8Array} 体
 * @param {number} [上限]
 * @returns {{字: string|null, 抜いた: boolean, 大きすぎ?: boolean}}
 */
export function 体の骨(体, 上限 = Infinity) {
  const 元 = バイトに(体);
  const 字に = new TextDecoder();
  const 切れ = [];
  let 始め = 0;
  let 抜いた = false;
  let 字にする量 = 0;
  let i = 0;
  for (;;) {
    i = バイトの場所(元, 字の印.data, i);
    if (i < 0) break;
    const 中の始め = i + 字の印.data.length;
    // 字の終わりの引用符を探す。\" と逃がした引用符は字の中なので飛ばす（前は最初の " で切っていたので、字の中に
    // \" があると途中で切れ、残りが骨に入って JSON として読めなくなった。見張りは読めない骨を断るので、それで
    // アプリの体まで断らないように。直前の \ が奇数個なら逃がした引用符）
    let 終わり = -1;
    for (let 探す = 中の始め; ;) {
      const 場所 = 元.indexOf(0x22, 探す);
      if (場所 < 0) break;
      let 斜線 = 0;
      for (let k = 場所 - 1; k >= 中の始め && 元[k] === 0x5c; k--) 斜線++;
      if (斜線 % 2 === 0) {
        終わり = 場所;
        break;
      }
      探す = 場所 + 1;
    }
    if (終わり < 0) break;
    if (終わり - 中の始め > 骨に残す長さ) {
      字にする量 += 中の始め - 始め;
      if (字にする量 > 上限) return { 字: null, 抜いた: true, 大きすぎ: true };
      切れ.push(字に.decode(元.subarray(始め, 中の始め)));
      始め = 終わり;
      抜いた = true;
    }
    i = 終わり + 1;
  }
  字にする量 += 元.length - 始め;
  if (字にする量 > 上限) return { 字: null, 抜いた, 大きすぎ: true };
  切れ.push(字に.decode(元.subarray(始め)));
  return { 字: 切れ.join(''), 抜いた };
}

/**
 * 体の骨で字にする量の上限（写真を抜いたあと）。アプリの体は数十〜数百 KB なので、4MB を超えるものは断る。
 * 512KB には下げない（2026-12-04 に測った：メンバー 54 人・記録 194 件の団体で、AI チャットが重い道具を 5 往復
 * 呼ぶと体は 611KB。道具の返事が会話に積もる。ふつうの 1 問目は 57KB・重い道具 1 往復で 200KB ほど）
 */
const 骨の字の上限 = 4 * 1024 * 1024;

/**
 * 流し読み（:streamGenerateContent）は、HTTP 200 を返してから、流れの中身でエラーを返すことがある
 *（2026-09-30：混み合っている時に、200 の体が {"error":{"code":503,…}} だけの JSON だった）。
 * 状態だけ見ていると送り直しも模型の切り替えも働かず、アプリの SDK は「Failed to parse stream」で止まる。
 * 最初の塊だけ先に読み、data: で始まらず { で始まる（＝エラーの JSON）なら、そのエラーの code を
 * 状態にした返事にして返す（送り直す訳が 503・429 を見分けられる）。普通の流れは、読んだ塊を頭に戻して返す。
 * 流し読み以外・体が無いもの・200 でないものは、そのまま返す。
 * @param {Response} 返事
 * @param {string} 道
 */
export async function 流れの先頭を見る(返事, 道) {
  if (!/:streamGenerateContent$/.test(道) || !返事 || !返事.body || 返事.status !== 200) return 返事;
  const 読む = 返事.body.getReader();
  let 先頭;
  try {
    先頭 = await 読む.read();
  } catch {
    return new Response('', { status: 502 });
  }
  if (先頭.done || !先頭.value) {
    // 中身の無い 200（最初の塊を待たずに流れが終わった）。最後の模型でなければ、上流へ送る が次の模型へ移る
    const 空 = new Response(new Uint8Array(0), {
      status: 返事.status,
      headers: 見出しを整える(返事.headers),
    });
    空.空の流れ = true;
    return 空;
  }
  const 文 = new TextDecoder().decode(先頭.value.subarray(0, 400)).trimStart();
  if (文.startsWith('{')) {
    // エラーの JSON。残りも読んで（小さい）、code を状態にして返す
    let 全部 = new TextDecoder().decode(先頭.value);
    for (;;) {
      const 次 = await 読む.read().catch(() => ({ done: true }));
      if (次.done) break;
      全部 += new TextDecoder().decode(次.value);
    }
    let 番号 = 502;
    try {
      const c = JSON.parse(全部).error.code;
      if (Number.isInteger(c) && c >= 400 && c < 600) 番号 = c;
    } catch {
      /* 読めなければ 502 のまま */
    }
    return new Response(全部, { status: 番号, headers: { 'Content-Type': 'application/json' } });
  }
  const 続き = new ReadableStream({
    start(c) {
      c.enqueue(先頭.value);
    },
    async pull(c) {
      try {
        const 次 = await 読む.read();
        if (次.done) c.close();
        else c.enqueue(次.value);
      } catch (e) {
        c.error(e);
      }
    },
    cancel(理由) {
      return 読む.cancel(理由);
    },
  });
  return new Response(続き, { status: 返事.status, headers: 見出しを整える(返事.headers) });
}

/**
 * 読み直した流れに付ける見出し。元の返事の Content-Encoding・Content-Length・Transfer-Encoding は外す
 * （体はもう解凍されて流れになっている。付けたままだと、ブラウザが「Failed to fetch」で受け取れない。
 * 2026-09-30、流し読みの先頭を見る修正でこれを踏み、AI チャットと写真の読み取りが止まった）
 */
export function 見出しを整える(元) {
  const 頭 = new Headers(元);
  for (const k of ['content-encoding', 'content-length', 'transfer-encoding']) 頭.delete(k);
  return 頭;
}

/** 模型を含む上流の道。[1] 前・[2] 模型・[3] 後ろ */
const 模型の道 = /^(\/(?:v1beta|v1)\/models\/)([^/:]+)(:(?:generateContent|streamGenerateContent))$/;

/**
 * 運営者の決めた順（src/unei.mjs の 順）の候補。決めていない・連鎖に無い模型を名指しした頼み（試験など）は null で、
 * 今までどおりの並びを使う
 * @param {string} 道
 * @param {{模型: string[]}|null} 順
 * @param {string|undefined} 連鎖 いつもの並び。アプリが頼む模型は、必ずこの中にある
 */
export function 決めた候補(道, 順, 連鎖) {
  const m = 順 && String(道).match(模型の道);
  const いつも = String(連鎖 || '')
    .split(',')
    .map((x) => x.trim());
  if (!m || !いつも.includes(m[2])) return null;
  return 順.模型.map((模型) => ({ 模型, 道: m[1] + 模型 + m[3] }));
}

/**
 * 決めた順に、自動の並べ直し（並べる）をかける。順を変える前の答えと打ち切りは忘れる
 * （残すと、変えたのに前の模型から試す）。先頭は固定 … 写真の読み取り。1 番目はいつも最初で、残りだけを並べ直す
 *（MODEL_CHAIN_FIRST と同じ扱い）
 */
export function 決めた順に並べる(決めた, 順, 答え, 遅い表, 先頭は固定, 今 = Date.now()) {
  const 後の答え = 答え.時 > 順.時 ? 答え : null;
  const 後の遅い = new Map([...遅い表].filter(([, 時]) => 時 > 順.時));
  const 固定 = 先頭は固定 ? 1 : 0;
  return [...決めた.slice(0, 固定), ...並べる(決めた.slice(固定), 後の答え, 後の遅い, 今)];
}

/**
 * 模型の切り替えの候補。要求された模型を先頭に、連鎖（MODEL_CHAIN。, 区切り。新しい順）の
 * 残りを並べた順に返す。要求した模型が連鎖に無い、または模型を含まない道（一覧）は、そのまま 1 つだけ。
 * 返すのは { 模型, 道 } の並び（道は模型の名前だけを入れ替えたもの）。
 * @param {string} 道 上流の道（/v1beta/models/{model}:generateContent など）
 * @param {string|undefined} 連鎖
 * @returns {{模型:string, 道:string}[]}
 */
export function 候補の模型たち(道, 連鎖, 頭から = false) {
  const m = String(道).match(模型の道);
  if (!m) return [{ 模型: '', 道 }];
  const 並び = String(連鎖 || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (!並び.includes(m[2])) return [{ 模型: m[2], 道 }];
  // 頭から：頼んだ模型に関わらず、連鎖の先頭（新しい模型）から試す。AI チャットはこれ（2026-10-13 に運用者が 3.8 から順にと決めた）
  if (頭から) return 並び.map((模型) => ({ 模型, 道: m[1] + 模型 + m[3] }));
  return [m[2], ...並び.filter((x) => x !== m[2])].map((模型) => ({ 模型, 道: m[1] + 模型 + m[3] }));
}

/**
 * 直近に答えた模型を見る長さ（ms）。この間に答えた模型を、連鎖の先頭に回す。
 * 打ち切った模型の控え（遅い模型）は Worker の実体ごとにしか持てず、呼ぶたびに別の実体に当たると効かない。
 * 2026-10-22〜25：3.8・3.7 が答えなくなり、AI チャットは 1 分おきの問いでも毎回 15 秒ずつ 2 回打ち切ってから
 * 3.6 に回った（最初の字まで 33 秒）。写真の読み取りも 3.6 が混むと 3.8・3.7 に 45 秒ずつ待ち、3.5 が答えるまで 70〜150 秒。
 * 呼んだ記録（chukei_calls）は実体をまたいで残るので、そこから直近に答えた模型を読む
 */
// 2026-11-20 本人「並びを自動で直す」：30 分 → 7 日。30 分だと、しばらく使わないと忘れて手書きの並び（答えない 3.8 が先頭）に戻り、
// 最初の 1 問の 1 字目まで平均 66 秒かかっていた（10/25〜11/20 の 42 回。AI のログでは 1 字目の中央 18.5 秒・半分が 20 秒超）
export const 答えた模型を見る長さ = 7 * 24 * 60 * 60 * 1000;
/**
 * 写真の読み取り（生成）は前の 30 分のまま（11/20 の決め「写真の読み取りの並びは変えない」）。写真では 3.7・3.8 が遅い
 * （考える量 0 でも 1 枚 100 秒前後。11/20 に手元で測った）。混んだ日にそれが最後に答えると、7 日覚えたままでは次の日の写真が
 * まずそれを 45 秒待ってから切り替える（11/18 は 3.7 が 186 秒で答えていた）。生成には見回りも無い
 */
export const 写真で答えた模型を見る長さ = 30 * 60 * 1000;
/** 種ごとの、直近に答えた模型を見る長さ */
export const 答えを見る長さ = (種) => (種 === '生成' ? 写真で答えた模型を見る長さ : 答えた模型を見る長さ);

/**
 * 直近に答えた模型（なければ空）。流し読み（AI チャット）と生成（写真の読み取りなど）で別に見る。
 * 読めなくても（表が無い・D1 が答えない）空を返し、いつもの順で送る
 * @param {{KAIZEN_DB?: any}} env
 * @param {'流し読み'|'生成'} 種
 */
export async function 直近に答えた模型(env, 種, 今 = Date.now()) {
  return (await 直近の答え(env, 種, 今)).模型;
}

/**
 * 直近の答え（答えた模型と、その時刻）。無ければ { 模型: '', 時: 0 }。打ち切った模型を後ろへ回すとき、打ち切ったあとに
 * 答えていれば戻すために時刻も持つ
 */
export async function 直近の答え(env, 種, 今 = Date.now()) {
  // 実体の中で 60 秒控える（毎回 D1 を読まない。答えたら 答えた模型を控える がすぐ入れ替える）
  const 控え = 答えた模型の控え.get(種);
  if (控え && 控え.期限 > 今) return { 模型: 控え.模型, 時: 控え.時 || 0 };
  if (!env || !env.KAIZEN_DB) return { 模型: '', 時: 0 };
  try {
    const 行 = await env.KAIZEN_DB.prepare(
      "SELECT used, at FROM chukei_calls WHERE kind = ?1 AND status = 200 AND used != '' AND at > ?2 ORDER BY at DESC LIMIT 1"
    )
      .bind(種, 今 - 答えを見る長さ(種))
      .first();
    const 模型 = (行 && 行.used) || '';
    const 時 = (行 && Number(行.at)) || 0;
    答えた模型の控え.set(種, { 模型, 時, 期限: 今 + 答えた模型の控えの長さ });
    return { 模型, 時 };
  } catch {
    return { 模型: '', 時: 0 };
  }
}

/**
 * 打ち切った模型を後ろへ回す長さ（ms。2026-11-20 本人「並びを自動で直す」）。打ち切った時刻は D1 の mokei_osoi に置き、
 * どの実体からも読む（前の 遅い模型 は実体ごとに 3 分だけで、ほかの実体に当たると毎回待っていた）
 */
export const 遅いを覚える長さ = 6 * 60 * 60 * 1000;
/** 打ち切った模型の控え（種ごとに { 表: Map(模型 → 打ち切った時刻), 期限 }。実体の中で 60 秒） */
const 打ち切りの控え = new Map();

/** この 遅いを覚える長さ の間に打ち切った模型と、その時刻（Map）。読めなければ空 */
export async function 最近打ち切った模型たち(env, 種, 今 = Date.now()) {
  const 控え = 打ち切りの控え.get(種);
  if (控え && 控え.期限 > 今) return 控え.表;
  const 表 = new Map();
  if (env && env.KAIZEN_DB) {
    try {
      const 結果 = await env.KAIZEN_DB.prepare('SELECT model, at FROM mokei_osoi WHERE kind = ?1 AND at > ?2')
        .bind(種, 今 - 遅いを覚える長さ)
        .all();
      for (const 行 of (結果 && 結果.results) || [])
        if (行 && 行.model) 表.set(String(行.model), Number(行.at) || 0);
    } catch {
      // 表が無い（migrations の前）・読めない：後ろへ回さずに送る
    }
  }
  打ち切りの控え.set(種, { 表, 期限: 今 + 答えた模型の控えの長さ });
  return 表;
}

/** 打ち切った模型を書く（D1 と、この実体の控え）。書けなくても止めない */
export async function 打ち切った模型を書く(env, 種, 模型, 今 = Date.now()) {
  if (!模型) return;
  const 控え = 打ち切りの控え.get(種);
  if (控え) 控え.表.set(模型, 今);
  if (!env || !env.KAIZEN_DB) return;
  await env.KAIZEN_DB.prepare('INSERT OR REPLACE INTO mokei_osoi (kind, model, at) VALUES (?1, ?2, ?3)')
    .bind(種, 模型, 今)
    .run();
}

/**
 * 候補の並びを、直近の答えと打ち切りで並べ直す（2026-11-20 本人「並びを自動で直す」）。
 *   ・遅いを覚える長さ の間に打ち切った模型は後ろへ（打ち切ったあとに答えていれば戻す）
 *   ・直近に答えた模型（遅くないもの）を先頭へ
 * 残りは連鎖の並びのまま。みな遅ければそのまま
 */
export function 並べる(候補, 答え, 遅い表, 今 = Date.now()) {
  if (!Array.isArray(候補) || 候補.length < 2) return 候補;
  const 遅いか = (模型) => {
    const 時 = 遅い表 && typeof 遅い表.get === 'function' ? 遅い表.get(模型) : 0;
    if (!時 || 今 - 時 >= 遅いを覚える長さ) return false;
    return !(答え && 答え.模型 === 模型 && 答え.時 > 時);
  };
  let 並び = 候補;
  if (答え && 答え.模型 && !遅いか(答え.模型)) 並び = 先頭に回す(並び, 答え.模型);
  const 速い = 並び.filter((x) => !遅いか(x.模型));
  return 速い.length ? [...速い, ...並び.filter((x) => 遅いか(x.模型))] : 並び;
}

/** 直近に答えた模型の控え（流し読み・生成ごと。実体の生きている間だけ） */
const 答えた模型の控え = new Map();
export const 答えた模型の控えの長さ = 60 * 1000;
/** いま答えた模型を控える（次の呼び出しで D1 を読まずに先頭に回す） */
export function 答えた模型を控える(種, 模型, 今 = Date.now()) {
  if (模型) 答えた模型の控え.set(種, { 模型, 時: 今, 期限: 今 + 答えた模型の控えの長さ });
}
/** 検査で控えを空にする（打ち切りの控えも） */
export function 答えた模型を忘れる() {
  答えた模型の控え.clear();
  打ち切りの控え.clear();
}

/** 候補の並びで、その模型を先頭に回す（ほかの並びは変えない）。候補に無ければそのまま */
export function 先頭に回す(候補, 模型) {
  const i = 候補.findIndex((x) => x.模型 === 模型);
  if (i <= 0) return 候補;
  return [候補[i], ...候補.slice(0, i), ...候補.slice(i + 1)];
}

/** 通してよいかの答えの控え（企画・人・団体ごと。実体の生きている間だけ。D1 の toosu にも置いて実体をまたいで使う） */
const 通す控え = new Map();
const 通す控えの長さ = { 通す: 10 * 60 * 1000, 通さない: 60 * 1000 };
/** Firestore に届かないとき、前に通した人を通し続けてよい長さ（最後に確かめてから） */
export const 届かないときの延長 = 60 * 60 * 1000;
/** 検査で控えを空にする */
export function 通す控えを忘れる() {
  通す控え.clear();
}

/** 控えの印（人を特定しないよう、企画・人・団体をまとめてハッシュにする） */
async function 控えの印(鍵) {
  const 値 = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('toosu:' + 鍵));
  return [...new Uint8Array(値)]
    .slice(0, 16)
    .map((x) => x.toString(16).padStart(2, '0'))
    .join('');
}
async function 雲の控えを読む(env, 印) {
  try {
    const 行 = await env.KAIZEN_DB.prepare('SELECT pass, until, checked, grp FROM toosu WHERE key = ?1')
      .bind(印)
      .first();
    return 行
      ? {
          通す: 行.pass === 1,
          期限: Number(行.until) || 0,
          確かめた: Number(行.checked) || 0,
          団体: String(行.grp || ''),
        }
      : null;
  } catch {
    return null;
  }
}
function 雲の控えに書く(env, 印, 控え) {
  return env.KAIZEN_DB.prepare(
    'INSERT INTO toosu (key, pass, until, checked, grp) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT(key) DO UPDATE SET pass = excluded.pass, until = excluded.until, checked = excluded.checked, grp = excluded.grp'
  )
    .bind(印, 控え.通す ? 1 : 0, 控え.期限, 控え.確かめた, 控え.団体 || '')
    .run()
    .catch(() => {});
}

/**
 * 中継を通してよい人か（2026-11-03 本人）。確認の済んだ団体の持ち主か、所属の証のある部員だけ通す。
 * 匿名のログインはいくらでも作れるので、ログインしているだけでは通さない（人を替えて Gemini の枠を使い切られる）。
 *
 * 決まり（firestore.rules）と同じ見方をここに書き写さず、その人の証で Firestore の団体を読めるかで決める
 *（読めるのは、確認の済んだ持ち主・所属の証のある部員）。
 *   団体が分かる（アプリが X-Kyudo-Group を付けた） … groups/{団体} を 1 回読むだけ（2026-11-04。前は米国の Firestore を 2 回続けて読んでいた）
 *   分からない（前の版のアプリ） … 匿名は member_claims/{本人} から団体を引き、メールは自分のメールの団体を引いてから読む
 * Firestore に届かないとき（混み・障害）は通さない。前に通した人だけ、最後に確かめてから 1 時間まで通す（2026-11-04。前は誰でも通していた）。
 * 答えは控える（通す 10 分・通さない 1 分）。実体の中と D1（toosu。印はハッシュ）の両方に置き、別の実体に当たっても読み直さない
 * @param {{sub: string, aud: string, email?: string, firebase?: {sign_in_provider?: string}}} 本人
 * @param {string} 証 その人の ID トークン（Firestore にその人として聞く）
 * @param {{読む?: (道: string, 中身?: object) => Promise<Response>, 今?: number, 団体?: string, env?: object, 待たずに?: Function}} [道具]
 */
export async function 通してよい人か(本人, 証, 道具 = {}) {
  return (await 通してよい人かと団体(本人, 証, 道具)).通す;
}

/**
 * 通してよい人か と同じ。通すときは、どの団体の人として通したか（団体）も返す（見出しが無いときは名簿から見つけた団体）。
 * 1 日の上限の団体の数えに使う。前は見出しの団体しか数えず、見出しを外して呼ぶと団体の上限（1 日 1,000 回）が効かなかった
 * （2026-11-20 の別の AI の点検の S4）
 * @returns {Promise<{通す: boolean, 団体: string}>}
 */
export async function 通してよい人かと団体(本人, 証, 道具 = {}) {
  const 今 = 道具.今 || Date.now();
  const 団体 = 団体の形.test(String(道具.団体 || '')) ? String(道具.団体) : '';
  const 鍵 = `${本人.aud}|${本人.sub}|${団体}`;
  let 控え = 通す控え.get(鍵);
  const 答え = (x) => ({ 通す: !!(x && x.通す), 団体: (x && x.通す && (団体 || x.団体)) || '' });
  if (控え && 控え.期限 > 今) return 答え(控え);
  const env = 道具.env;
  const 印 = env && env.KAIZEN_DB ? await 控えの印(鍵) : '';
  if (印) {
    const 雲 = await 雲の控えを読む(env, 印);
    if (雲 && (!控え || 雲.確かめた > 控え.確かめた)) 控え = 雲;
    if (控え && 控え.期限 > 今) {
      通す控え.set(鍵, 控え);
      return 答え(控え);
    }
  }
  const 読む = 道具.読む || 本人として読む(本人, 証, 道具.印);
  let 通す;
  let 見つけた団体 = 団体;
  try {
    if (団体) 通す = await 団体を一度で読めるか(団体, 読む);
    else {
      const 見つけた = await 団体を読めるか(本人, 読む);
      通す = !!見つけた;
      見つけた団体 = typeof 見つけた === 'string' ? 見つけた : '';
    }
  } catch {
    return 答え(控え && 控え.通す && 今 - 控え.確かめた < 届かないときの延長 ? 控え : null);
  }
  const 新 = {
    通す,
    期限: 今 + (通す ? 通す控えの長さ.通す : 通す控えの長さ.通さない),
    確かめた: 今,
    団体: 通す ? 見つけた団体 : '',
  };
  通す控え.set(鍵, 新);
  if (通す控え.size > 5000) 通す控え.clear();
  if (印) {
    const 書く = 雲の控えに書く(env, 印, 新);
    if (道具.待たずに) 道具.待たずに(書く);
  }
  return 答え(新);
}

/** その人の証で Firestore を読む口。(道, 問い?) → Response */
function 本人として読む(本人, 証, 印) {
  const 根 = `https://firestore.googleapis.com/v1/projects/${本人.aud}/databases/(default)/documents`;
  return (道, 中身) =>
    時間つきfetch(根 + 道, {
      method: 中身 ? 'POST' : 'GET',
      // 端末の App Check の印をそのまま添える。Firestore で App Check を強いると、印の無い読みは断られ、
      // 全員が「通さない」になる（2026-11-13。強いる前に気づいた）
      headers: {
        Authorization: 'Bearer ' + 証,
        'Content-Type': 'application/json',
        ...(印 ? { 'X-Firebase-AppCheck': 印 } : {}),
      },
      body: 中身 ? JSON.stringify(中身) : undefined,
    });
}

/**
 * 運営者が、この団体か、この部員の AI を止めているか。部員がだれかは、止めた人のいる団体のときだけ、所属の証を読んで見分ける。
 * 証がもう無い人は、ログインを止められて証を消された人とみなす（通してよい人かの控えは 10 分残る）。
 * Firestore に届かないときは止めない（同じ団体の、止めていない人まで使えなくなる）
 */
async function 相手を止めているか(設定, 団体, 本人, 読む) {
  if (団体を止めているか(設定, 団体, 'AI')) return true;
  if (本人.firebase?.sign_in_provider !== 'anonymous' || !部員を選んでいるか(設定, 団体)) return false;
  try {
    const r = await 読む(`/member_claims/${encodeURIComponent(本人.sub)}`);
    if (r.status >= 500 || r.status === 429) throw new Error('届かない ' + r.status);
    if (!r.ok) return true;
    return 部員を止めているか(設定, 団体, (await r.json()).fields?.memberId?.stringValue, 'AI');
  } catch (e) {
    console.warn('所属の証を読めず、止めている部員か分かりませんでした', e && e.message);
    return false;
  }
}

/** 団体が分かっているとき：その人の証で groups/{団体} を 1 回読めるか（決まりが決める） */
async function 団体を一度で読めるか(団体, 読む) {
  const r = await 読む(`/groups/${団体}`);
  if (r.status >= 500 || r.status === 429) throw new Error('届かない');
  // 団体の文書が無くても（404）、読むのを許されたなら決まりは通している
  return r.ok || r.status === 404;
}

async function 団体を読めるか(本人, 読む) {
  const 届かない = (r) => r.status >= 500 || r.status === 429;
  let 団体;
  if (本人.firebase && 本人.firebase.sign_in_provider === 'anonymous') {
    const r = await 読む(`/member_claims/${encodeURIComponent(本人.sub)}`);
    if (届かない(r)) throw new Error('届かない');
    if (!r.ok) return false;
    const j = await r.json();
    団体 = j.fields && j.fields.groupId && j.fields.groupId.stringValue;
  } else {
    if (!本人.email) return false;
    const r = await 読む(':runQuery', {
      structuredQuery: {
        from: [{ collectionId: 'group_accounts' }],
        where: {
          fieldFilter: { field: { fieldPath: 'email' }, op: 'EQUAL', value: { stringValue: 本人.email } },
        },
        limit: 1,
      },
    });
    if (届かない(r)) throw new Error('届かない');
    if (!r.ok) return false;
    const j = await r.json();
    const 帳面 = (Array.isArray(j) ? j : []).find((x) => x && x.document);
    団体 = 帳面 && (帳面.document.fields?.id?.stringValue || 帳面.document.name.split('/').pop());
  }
  if (!団体 || !団体の形.test(団体)) return false;
  const r = await 読む(`/groups/${団体}`);
  if (届かない(r)) throw new Error('届かない');
  // 団体の文書が無くても（404）、読むのを許されたなら決まりは通している。通すときは見つけた団体を返す（1 日の上限の数え）
  return r.ok || r.status === 404 ? 団体 : false;
}

/** Firebase の ID トークンを確かめる。返すのは中身（sub, aud, ...） */
async function 証を確かめる(証, 企画たち) {
  const { 中身 } = await 署名を確かめる(証, 証の鍵を選ぶ);
  if (!企画たち.includes(中身.aud)) throw new Error('企画が違う');
  if (中身.iss !== `https://securetoken.google.com/${中身.aud}`) throw new Error('発行元が違う');
  if (!中身.sub) throw new Error('人が無い');
  return 中身;
}

/** 上流の道の種（流し読み・生成） */
// Gemini Decision は「判定」。写真の読み取り（生成）の「直近に答えた模型」に混ぜない
const 道の種 = (道) => (/:streamGenerateContent$/.test(道) ? '流し読み' : 道 === 判定の道 ? '判定' : '生成');
/** 上流の道の模型の名（一覧の道などで無ければ空） */
const 道の模型 = (道) =>
  道 === 判定の道 ? 判定の模型 : (String(道).match(/models\/([^/:]+):/) || [])[1] || '';

/** 呼んだ記録（chukei_calls）を残す日数。遅さを調べるためだけなので短く */
export const 呼んだ記録の日数 = 90;

/**
 * 受けた時点の行（状態 0・答えはまだ）を書き、その行の番号（rowid）を返す。答えが来たら 呼んだ記録を書き足す で埋める。
 * 状態 0 のまま残った行は、答えが来る前に使う人が閉じた（または実体が止まった）呼び出し（2026-11-28 本人）
 */
export async function 受けた記録を書く(env, 記録, 今 = Date.now()) {
  const 種 = 道の種(記録.道);
  const 頼んだ模型 = 道の模型(記録.道);
  const 結果 = await env.KAIZEN_DB.prepare(
    "INSERT INTO chukei_calls (at, project, kind, requested, used, status, first_ms, sends, busy, slow, appcheck, pre_ms) VALUES (?1, ?2, ?3, ?4, '', 0, NULL, 0, 0, 0, '', ?5) RETURNING rowid"
  )
    .bind(今, String(記録.企画 || ''), 種, 頼んだ模型, Number(記録.前ぶれ) || 0)
    .first();
  return 結果 && 結果.rowid != null ? 結果.rowid : null;
}

/** 受けた行に、答えの結果を書き足す */
export async function 呼んだ記録を書き足す(env, 行, 記録) {
  await env.KAIZEN_DB.prepare(
    'UPDATE chukei_calls SET used = ?2, status = ?3, first_ms = ?4, sends = ?5, busy = ?6, slow = ?7, appcheck = ?8 WHERE rowid = ?1'
  )
    .bind(
      行,
      記録.使った模型 || '',
      記録.状態,
      記録.先頭まで,
      記録.送った回数 || 0,
      記録.混んだ || 0,
      記録.遅かった || 0,
      String(記録.印 || '')
    )
    .run();
  await 鍵を書く(env, 行, 記録);
}

/**
 * 答えた鍵と断られた鍵の番号を、呼んだ行に書く。0010 の表を流す前でも呼んだ記録そのものは残るよう、別の文にして、
 * 書けなくても黙って捨てる
 */
async function 鍵を書く(env, 行, { 答えた鍵 = '', 断られた = [] }) {
  if (!行 || (!答えた鍵 && !断られた.length)) return;
  await env.KAIZEN_DB.prepare('UPDATE chukei_calls SET kagi = ?2, kotowari = ?3 WHERE rowid = ?1')
    .bind(行, 答えた鍵, 断られた.join(' '))
    .run()
    .catch(() => {});
}

/**
 * Gemini を 1 回呼んだ記録を残す。人を特定するもの（uid・中身）は置かない。
 * 何の模型で答えたか・最初の答えまで何ミリ秒か・何回送ったか（鍵や模型の切り替え）・混みの待ちの回数。
 */
export async function 呼んだ記録を残す(env, 記録, 今 = Date.now()) {
  const 種 = 道の種(記録.道);
  const 頼んだ模型 = 道の模型(記録.道);
  // appcheck … App Check の印の様子（ok・none・bad）。pre_ms … 受けてから上流へ送り始めるまで（前ぶれ。証・通してよいか・回数・体）
  const 結果 = await env.KAIZEN_DB.prepare(
    'INSERT INTO chukei_calls (at, project, kind, requested, used, status, first_ms, sends, busy, slow, appcheck, pre_ms) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)'
  )
    .bind(
      今,
      String(記録.企画 || ''),
      種,
      頼んだ模型,
      記録.使った模型 || '',
      記録.状態,
      記録.先頭まで,
      記録.送った回数 || 0,
      記録.混んだ || 0,
      記録.遅かった || 0,
      String(記録.印 || ''),
      Number(記録.前ぶれ) || 0
    )
    .run();
  await 鍵を書く(env, 結果 && 結果.meta && 結果.meta.last_row_id, 記録);
}

export async function 古い呼んだ記録を消す(env, 今 = Date.now()) {
  if (!env.KAIZEN_DB) return 0;
  const 結果 = await env.KAIZEN_DB.prepare('DELETE FROM chukei_calls WHERE at < ?1')
    .bind(今 - 呼んだ記録の日数 * 86400000)
    .run();
  return (結果 && 結果.meta && 結果.meta.changes) || 0;
}

/** 通してよいかの控え（toosu）の期限の過ぎたものと、部員のログインを試した数（kojin_tries）の古いものを消す */
export async function 古い控えを消す(env, 今 = Date.now()) {
  if (!env.KAIZEN_DB) return 0;
  const 甲 = await env.KAIZEN_DB.prepare('DELETE FROM toosu WHERE checked < ?1')
    .bind(今 - 届かないときの延長 - 86400000)
    .run();
  const 乙 = await env.KAIZEN_DB.prepare('DELETE FROM kojin_tries WHERE at < ?1')
    .bind(今 - 呼んだ記録の日数 * 86400000)
    .run();
  return ((甲 && 甲.meta && 甲.meta.changes) || 0) + ((乙 && 乙.meta && 乙.meta.changes) || 0);
}

/**
 * 判定の写真を、同じ人の次の頼みのために 2 分だけ預かる（12/18 本人「うん」。立ち順の読み取りは 1 枚の写真に 2 回問う）。
 * 置き場はこの場所の Cache（実体をまたいで残る。別の場所に届いた頼みは見つからず 409 になり、アプリが写真を付けて送り直す）。
 * 鍵は人（ログインの sub）とくじの id。ほかの人は取り出せない。写真のほかは置かない
 */
export const 預かりの秒 = 120;
const 預かりの道 = (人, id) =>
  new Request(`https://azuke.kyudo.invalid/${encodeURIComponent(人 || '-')}/${id}`);
export async function 預かる(人, 写真, 置き場 = globalThis.caches && caches.default) {
  if (!置き場 || !写真 || !写真.length) return '';
  const id = crypto.randomUUID();
  await 置き場.put(
    預かりの道(人, id),
    new Response(写真, {
      headers: { 'Cache-Control': `max-age=${預かりの秒}`, 'Content-Type': 'text/plain' },
    })
  );
  return id;
}
export async function 預かりを出す(人, id, 置き場 = globalThis.caches && caches.default) {
  if (!置き場 || !/^[0-9a-f-]{36}$/.test(String(id))) return null;
  const r = await 置き場.match(預かりの道(人, id));
  return r ? new Uint8Array(await r.arrayBuffer()) : null;
}
const 字のバイト = (t) => new TextEncoder().encode(t);
function 探す(体, 目, 始め = 0) {
  outer: for (let i = 始め; i <= 体.length - 目.length; i++) {
    for (let j = 0; j < 目.length; j++) if (体[i + j] !== 目[j]) continue outer;
    return i;
  }
  return -1;
}
/** 体（JSON のバイト）から最初の "data":"…" の中身（写真の base64）を抜き出す。字にほどかない */
export function 写真を抜き出す(体) {
  const 目 = 字のバイト('"data":"');
  const i = 探す(体, 目);
  if (i < 0) return null;
  const 始 = i + 目.length;
  const 終 = 体.indexOf(0x22, 始);
  return 終 > 始 ? 体.slice(始, 終) : null;
}
/** 体の "data":"@azuke" を、預かった写真に差し替えた新しいバイトを返す（無ければ null） */
export function 預かりを差す(体, 写真) {
  const 目 = 字のバイト('"data":"@azuke"');
  const i = 探す(体, 目);
  if (i < 0) return null;
  const 頭 = 字のバイト('"data":"');
  const 出 = new Uint8Array(体.length - 目.length + 頭.length + 写真.length + 1);
  出.set(体.subarray(0, i), 0);
  出.set(頭, i);
  出.set(写真, i + 頭.length);
  出[i + 頭.length + 写真.length] = 0x22;
  出.set(体.subarray(i + 目.length), i + 頭.length + 写真.length + 1);
  return 出;
}
