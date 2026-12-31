/**
 * 団体の登録のメールを、窓口の Gmail から送る（POST /touroku。2026-12-28）。
 *
 * ■ なぜ
 *   登録のメールは Firebase が送っていて、無料のプランでは 1 日 5 通まで。6 人目から登録できなかった（12/23 に見つけた）。
 *   リンクを作るだけなら 1 日 20,000 件まで無料なので、作るのと送るのを Google の Apps Script（apps-script/touroku.gs。
 *   窓口の Gmail で動く。1 日 100 通）に任せる。ここは、送ってよい頼みかを確かめて渡すだけ。
 *
 * ■ リンクはここを通らない
 *   リンクを持つ人は、そのアドレスの口座に入れる。作るのも送るのも Apps Script の中で済ませ、返事は送れたかどうかだけにする。
 *   置く秘密は合言葉（TOUROKU_AIKOTOBA）1 つで、漏れてもできるのは登録のメールを送ることだけ。
 *
 * ■ 受けるもの
 *   POST /touroku  体: {"メール", "団体名", "種類"}   ログインの前なので証は無い。App Check の印と出どころを見る
 *   返す: {"結果": ...}
 *     '送った'      200
 *     '使い捨て'    403  使い捨てのアドレス
 *     '止め'        503  運営者が新しい登録を止めている
 *     '続けすぎ'    429  1 分の回数
 *     '今日はもう'  429  同じアドレスに 1 日 5 通
 *     '送れない'    503  ここからは送れない（1 日の数を使い切った・Apps Script の不調）。アプリは Firebase の道で送る
 *   団体がもうあるアドレスでも同じに送り、同じ返事をする（あるかどうかを外から分からせない）。
 *   TOUROKU_URL か TOUROKU_AIKOTOBA が置かれていなければ 404（アプリは今までどおり Firebase の道で送る）
 *
 * ■ 数
 *   D1 の ichinichi に、日ごとに置く。アドレスと通信元は合言葉を混ぜたハッシュ。全体の数と送れなかった数は
 *   「touroku|日|全体」「touroku|日|だめ」のまま（今日の様子を見られるように）。日の境目は src/ichinichi.mjs と同じ
 */
import { 枠の日 } from './ichinichi.mjs';
import { サービスアカウントを選ぶ, サービスの証 } from './kojin.mjs';

/** 1 日の上限。全体は wrangler.toml の TOUROKU_DAILY（窓口の Gmail の 100 通を、本番と検証環境で分ける） */
export const 一日の数 = { アドレス: 5, 通信元: 20, 全体: 80 };
/** Apps Script の返事を待つ長さ（ms）。ふつうは 2〜5 秒 */
const 待つ長さ = 25_000;
const 体の上限 = 4096;

const メールの形 = /^[^\s@<>"'(),:;\\]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/;
/** 誰にも届かない、見本用の住所（RFC 2606）。検査で使う。送ると窓口の Gmail に不達の知らせが返るだけ */
const 見本の住所 = /[@.](example\.(com|net|org|jp)|example|test|invalid|localhost)$/;

const 返す = (状態, 結果) => ({ 状態, 中身: { 結果 } });

/** 置かれているか。住所は Apps Script のものだけ（合言葉をよそへ送らない） */
const 置かれているか = (env) =>
  !!env.TOUROKU_AIKOTOBA && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(env.TOUROKU_URL || '');

async function 印にする(env, 字) {
  const 値 = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`touroku:${env.TOUROKU_AIKOTOBA}:${字}`)
  );
  return [...new Uint8Array(値)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 1 つ足して、今日いくつ目かを返す */
async function 足す(env, 鍵, 日) {
  const 行 = await env.KAIZEN_DB.prepare(
    'INSERT INTO ichinichi (key, day, n) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET n = n + 1 RETURNING n'
  )
    .bind(鍵, 日)
    .first();
  return Number(行.n);
}

/** 足した 1 つを戻す。戻せなくても、返事は変えない */
const 戻す = (env, 鍵) =>
  env.KAIZEN_DB.prepare('UPDATE ichinichi SET n = n - 1 WHERE key = ?1 AND n > 0 RETURNING n')
    .bind(鍵)
    .first()
    .catch(() => {});

/** 運営者が新しい登録を止めているか（D1 の unei_settei の行「止め」）。表が無い・読めないときは止めていない */
async function 止めているか(env, 今) {
  try {
    const 行 = await env.KAIZEN_DB.prepare("SELECT value FROM unei_settei WHERE key = '止め'").first();
    const 登録 = 行 && JSON.parse(行.value).登録;
    return !!登録 && typeof 登録 === 'object' && (typeof 登録.まで !== 'number' || 登録.まで > 今);
  } catch {
    return false;
  }
}

/**
 * 使い捨てのアドレスか（Firestore の disposable_domains。アプリの src/suteMail.js と同じく、親のドメインも見る）。
 * 読めなければ通す：団体を作るときに決まり（firestore.rules）がもう一度断る
 */
async function 使い捨てか(env, 企画, ドメイン, 送る) {
  try {
    const 鍵 = サービスアカウントを選ぶ(env.FIREBASE_SA_KEYS, 企画);
    if (!鍵) return false;
    const 部 = ドメイン.split('.');
    const 候補 = 部.slice(0, -1).map((_, i) => 部.slice(i).join('.'));
    const 根 = `projects/${企画}/databases/(default)/documents`;
    const 返り = await 送る(`https://firestore.googleapis.com/v1/${根}:batchGet`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await サービスの証(鍵, 企画, { 送る })}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ documents: 候補.map((x) => `${根}/disposable_domains/${x}`) }),
    });
    return 返り.ok && (await 返り.json()).some((x) => x.found);
  } catch {
    return false;
  }
}

/** Apps Script に、リンクを作って送ってもらう。返事が読めない・来ないときは、送れているかもしれないので '分からない' */
async function 送ってもらう(env, 頼み, 送る) {
  try {
    const 返り = await 送る(env.TOUROKU_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ 合言葉: env.TOUROKU_AIKOTOBA, ...頼み }),
      signal: AbortSignal.timeout(待つ長さ),
    });
    const { 結果, 訳 } = await 返り.json();
    if (結果 !== '送った') console.warn('登録のメールを送れませんでした', String(訳 || '').slice(0, 80));
    return 結果 === '送った' || 結果 === 'だめ' ? 結果 : '分からない';
  } catch (e) {
    // Apps Script の転びは HTML で返る（JSON として読めない）。宛先は残さない
    console.warn('登録のメールを送れませんでした', e && e.name);
    return '分からない';
  }
}

/**
 * @param {Request} request
 * @param {any} env
 * @param {{元: string, 企画: string, 回数に収まるか: Function, 印で止めるか: () => Promise<boolean>,
 *   送る?: typeof fetch, 今?: number}} 道具 元 … 確かめた出どころ（リンクの戻り先になる）
 * @returns {Promise<{状態: number, 中身: object}>}
 */
export async function 登録のメールを受ける(
  request,
  env,
  { 元, 企画, 回数に収まるか, 印で止めるか, 送る = (...引数) => fetch(...引数), 今 = Date.now() }
) {
  if (!置かれているか(env) || !env.KAIZEN_DB) return { 状態: 404, 中身: { error: 'この道はありません' } };
  if (request.method !== 'POST') return { 状態: 405, 中身: { error: 'POST で呼んでください' } };
  if (!元) return { 状態: 403, 中身: { error: '出どころが分かりません' } };

  const 字 = await request.text();
  let 体;
  try {
    体 = 字.length <= 体の上限 ? JSON.parse(字) : null;
  } catch {
    体 = null;
  }
  // 長すぎるものは切らずに断る（団体名はリンクが運んで、そのまま団体の名前になる）
  const 読む = (x, 長さ) => {
    const 値 = typeof x === 'string' ? x.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').trim() : '';
    return 値.length <= 長さ ? 値 : '';
  };
  const メール = 読む(体?.メール, 254).toLowerCase();
  const 団体名 = 読む(体?.団体名, 100);
  const 種類 = 読む(体?.種類, 20);
  if (!メールの形.test(メール) || !団体名) return { 状態: 400, 中身: { error: '形が違います' } };
  if (見本の住所.test(メール)) return 返す(503, '送れない');

  const 通信元 = request.headers.get('CF-Connecting-IP') || '';
  if (!(await 回数に収まるか({ sub: '登録:' + 通信元 }, env.RATE_TOUROKU))) return 返す(429, '続けすぎ');
  if (await 印で止めるか()) return { 状態: 401, 中身: { error: 'この端末の確かめに失敗しました', 印: 'appcheck' } };
  if (await 止めているか(env, 今)) return 返す(503, '止め');
  if (await 使い捨てか(env, 企画, メール.split('@')[1], 送る)) return 返す(403, '使い捨て');

  const 日 = 枠の日(今);
  const 宛の鍵 = await 印にする(env, `${日}|宛|${メール}`);
  // ここから送れなかった回は、このアドレスの数に入れない（1 通も届いていないのに「届いているメールのリンクを」と出るため）
  const 送れない = async () => {
    await 戻す(env, 宛の鍵);
    return 返す(503, '送れない');
  };
  try {
    if ((await 足す(env, 宛の鍵, 日)) > 一日の数.アドレス) return 返す(429, '今日はもう');
    if ((await 足す(env, await 印にする(env, `${日}|元|${通信元}`), 日)) > 一日の数.通信元)
      return await 送れない();
    const 全体の上限 = Number(env.TOUROKU_DAILY) || 一日の数.全体;
    if ((await 足す(env, `touroku|${日}|全体`, 日)) > 全体の上限) return await 送れない();
  } catch (e) {
    // 数えられないときは送らない（窓口の Gmail の 1 日の数を守る）。アプリは Firebase の道で送る
    console.warn('登録のメールの数を数えられませんでした', e && e.message);
    return 返す(503, '送れない');
  }

  const 出た = await 送ってもらう(env, { メール, 団体名, 種類, 元 }, 送る);
  if (出た === '送った') return 返す(200, '送った');
  // 送っていないと分かったら、全体の数も戻す（故障が続いた日に残りを使い切り、直ったあとも送れなかった。2027-01-01）
  if (出た === 'だめ') await 戻す(env, `touroku|${日}|全体`);
  await 足す(env, `touroku|${日}|だめ`, 日).catch(() => {});
  return 送れない();
}
