/**
 * 部員のログインの確かめ（POST /kojin。2026-11-04 本人：ログインの総当たりができないように）。
 *
 * ■ なぜ
 *   前は部員の端末が、匿名で入ったあと自分で逆引き表（groups/{団体}/member_lookup/{個人ID}）を引き、
 *   所属の証（member_claims/{uid}）を書いていた。匿名の口座は誰でもいくらでも作れ、逆引き表は 1 件ずつなら
 *   誰でも引けたので、個人ID（6 字）が合っているかを回数の上限なしに試せた（決まりは失敗を数えられない）。
 *   30 人の団体なら当たりが 30 個あり、約 3,000 万回で 1 人に当たる。試されるだけで Firestore の 1 日の
 *   無料の読み（5 万回）も食いつぶされ、全団体が止まる。
 *   いまは端末は逆引き表を読めず（決まりで持ち主だけ）、証も書けない。ここが回数を絞ってから、サービスアカウントで
 *   引いて確かめ、証を書く。
 *
 * ■ 受けるもの
 *   POST /kojin  Authorization: Bearer <匿名のログインの証>  体: {"団体": "<groups の鍵>", "鍵": "<個人ID か招待の合言葉>"}
 *   返す（200）: {"結果": "入れた", "memberId": "...", "名前": "..."} か {"結果": "見つからない"|"期限切れ"|"団体がまだ"|"4桁は終わり"}
 *     か {"結果": "在籍していない", "在籍": "卒業"|"退部", "種類": "<団体の種類>", "呼び方": "<自分で決めた呼び方>"}（11/26）
 *     か {"結果": "止めている"}（運営者が、その団体か部員のログインを止めている。12/24。src/unei.mjs の 相手）
 *   ほかの状態: 400 形が違う・401 証が違う・403 匿名でない・429 試しすぎ・503 Firestore に届かない
 *   鍵（FIREBASE_SA_KEYS）が置かれていなければ 404（古い中継と同じ答え。アプリは前の道で入る）
 *
 * ■ 確かめること（前の firestore.rules の member_claims の決まりと同じ）
 *   ・回数：通信元（IP）ごとに 1 分 10 回・団体ごとに 1 分 60 回（RATE_KOJIN・RATE_KOJIN_GROUP）
 *   ・団体：帳面（group_accounts）があり、確認済み（verified）（今ある団体の猶予は 11/10 に終わり、12/4 に外した）
 *   ・鍵：6 字（I・L・O・0・1 を除く大文字と数字）か、期限内の招待の合言葉（4 桁は 12/3 から「4桁は終わり」）
 *   ・部員：逆引き表の memberId が名簿にいて、在籍している（卒業・退部でない。2026-11-26 本人。src/zaiseki.mjs）
 *   試した結果は D1（kojin_tries）に数だけ残す（人・通信元・団体は置かない）
 *
 * ■ 無料枠
 *   サービスアカウントの鍵で署名するのは、1 時間に 1 回（取ったアクセストークンを実体の中で控える）。
 *   1 回の確かめで Firestore を 3 回読み 1 回書く（帳面・逆引き表・名簿・証）
 */

import { 時間つきfetch } from './matsu.mjs';
import { 印を強いるか } from './kagi.mjs';
import { 在籍の状態 } from './zaiseki.mjs';
import { 設定を読む, 団体を止めているか, 部員を止めているか } from './unei.mjs';

// 今ある団体の確認の猶予（11/10 まで）と 4 桁の個人ID（12/2 まで）は、期限が過ぎたので 12/4 に外した。
// 4 桁の鍵・4 桁の証は、いつでも断る（決まりの isClaimedMember・アプリの src/kojinId.js と同じ）
const 六字の形 = /^[A-HJKMNP-Z2-9]{6}$/;
const 四桁の形 = /^[0-9]{4}$/;
const IDの形 = /^[0-9A-Za-z_-]{1,64}$/;

/** サービスアカウントのアクセストークンの控え（企画ごと。実体の生きている間だけ） */
const 証の控え = new Map();
/** 検査で控えを空にする */
export function 証の控えを忘れる() {
  証の控え.clear();
}

/**
 * 置かれた鍵（FIREBASE_SA_KEYS）から、その企画のサービスアカウントを選ぶ。
 * 形は 企画→鍵の JSON の表（{"kyudoscoremanager": {...}, "kyudoscoremanager-stg": {...}}）か、鍵の並び（project_id で選ぶ）か、鍵 1 つ
 */
export function サービスアカウントを選ぶ(置いたもの, 企画) {
  if (!置いたもの) return null;
  let 中身;
  try {
    中身 = typeof 置いたもの === 'string' ? JSON.parse(置いたもの) : 置いたもの;
  } catch {
    return null;
  }
  const 使える = (鍵) =>
    鍵 &&
    typeof 鍵 === 'object' &&
    鍵.client_email &&
    鍵.private_key &&
    (!鍵.project_id || 鍵.project_id === 企画)
      ? 鍵
      : null;
  if (Array.isArray(中身)) return 中身.map(使える).find(Boolean) || null;
  if (中身 && 中身.type === 'service_account') return 使える(中身);
  return 使える(中身 && 中身[企画]);
}

const b64url = (バイト) =>
  btoa(String.fromCharCode(...new Uint8Array(バイト)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const 字をb64url = (字) => b64url(new TextEncoder().encode(字));

function PEMをバイトに(pem) {
  const 中 = String(pem)
    .replace(/-----[^-]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(中);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Realtime Database を読み書きするときの範囲（ライブの期限を延ばす src/enchou.mjs。2026-11-26） */
export const RTDBの範囲 =
  'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email';

/**
 * サービスアカウントで Firestore を読み書きするアクセストークン（1 時間）。控えがあればそれを使う。
 * 範囲 を替えると別の証（Realtime Database は RTDBの範囲。サービスアカウントに Realtime Database の役割が要る）
 * @param {{client_email: string, private_key: string, private_key_id?: string}} 鍵
 * @param {string} 企画
 */
export async function サービスの証(
  鍵,
  企画,
  { 送る = 時間つきfetch, 今 = Date.now(), 範囲 = 'https://www.googleapis.com/auth/datastore' } = {}
) {
  const 控えの鍵 = 範囲 === 'https://www.googleapis.com/auth/datastore' ? 企画 : `${企画}|${範囲}`;
  const 控え = 証の控え.get(控えの鍵);
  if (控え && 控え.期限 > 今 + 60000) return 控え.証;
  const 秒 = Math.floor(今 / 1000);
  const 本文 =
    字をb64url(
      JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(鍵.private_key_id ? { kid: 鍵.private_key_id } : {}) })
    ) +
    '.' +
    字をb64url(
      JSON.stringify({
        iss: 鍵.client_email,
        scope: 範囲,
        aud: 'https://oauth2.googleapis.com/token',
        iat: 秒,
        exp: 秒 + 3600,
      })
    );
  const 秘密 = await crypto.subtle.importKey(
    'pkcs8',
    PEMをバイトに(鍵.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const 署名 = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', 秘密, new TextEncoder().encode(本文));
  const r = await 送る('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: 本文 + '.' + b64url(署名),
    }).toString(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error('サービスアカウントの証を取れません');
  証の控え.set(控えの鍵, { 証: j.access_token, 期限: 今 + (Number(j.expires_in) || 3600) * 1000 });
  return j.access_token;
}

/** Firestore の REST の値を読む */
const 字 = (欄) => (欄 && typeof 欄.stringValue === 'string' ? 欄.stringValue : '');
const 真偽 = (欄) => !!(欄 && 欄.booleanValue === true);
const 時刻 = (欄) => (欄 && 欄.timestampValue ? Date.parse(欄.timestampValue) : NaN);

/**
 * 体（{団体, 鍵}）・団体の帳面・逆引き表から、入れてよいかを決める（雲には触らない。検査できるよう外に出す）。
 * @returns {'通す'|'見つからない'|'期限切れ'|'団体がまだ'|'4桁は終わり'}
 */
export function 入れてよいか({ 鍵, 帳面, 逆引き, 今 }) {
  if (!帳面) return '見つからない';
  if (!真偽(帳面.fields && 帳面.fields.verified)) return '団体がまだ';
  if (!逆引き) return '見つからない';
  const 欄 = 逆引き.fields || {};
  // 消した印の行（アプリが行を消す代わりに書く。kyudoscoremanager_app の src/kojinId.js）は無いものとして扱う
  if (!字(欄.memberId) || 真偽(欄['消した'])) return '見つからない';
  if (真偽(欄['招待'])) {
    // 期限の無い招待の文書は使えない（前の決まりと同じ）
    const 期限 = 時刻(欄.expiresAt);
    return Number.isFinite(期限) && 期限 > 今 ? '通す' : '期限切れ';
  }
  if (六字の形.test(鍵)) return '通す';
  if (四桁の形.test(鍵)) return '4桁は終わり';
  return '見つからない';
}

/**
 * POST /kojin を受ける。
 * @param {Request} request
 * @param {object} env FIREBASE_SA_KEYS・RATE_KOJIN・RATE_KOJIN_GROUP・KAIZEN_DB・APPCHECK_MODE
 * @param {{sub: string, aud: string, firebase?: {sign_in_provider?: string}}} 本人 確かめたログインの証の中身
 * @param {{印の様子?: string, 送る?: Function, 今?: number, 回数に収まるか: Function, 待たずに?: (p: Promise<any>) => void}} 道具
 * @returns {Promise<{状態: number, 中身: object}>}
 */
export async function 部員を確かめる(request, env, 本人, 道具) {
  const 鍵束 = サービスアカウントを選ぶ(env.FIREBASE_SA_KEYS, 本人.aud);
  // 鍵が無ければ、古い中継と同じ答え（アプリは前の道で入る。決まりを配るまでのつなぎ）
  if (!鍵束) return { 状態: 404, 中身: { error: 'この道は中継しません' } };
  if (request.method !== 'POST') return { 状態: 405, 中身: { error: 'POST で呼んでください' } };
  if (!(本人.firebase && 本人.firebase.sign_in_provider === 'anonymous'))
    return { 状態: 403, 中身: { error: '部員のログインは匿名の口座で呼んでください' } };
  if (Number(request.headers.get('Content-Length') || 0) > 2048)
    return { 状態: 413, 中身: { error: '大きすぎます' } };
  let 体;
  try {
    体 = JSON.parse((await request.text()).slice(0, 2048));
  } catch {
    return { 状態: 400, 中身: { error: 'JSON として読めません' } };
  }
  const 団体 = String((体 && 体.団体) || '');
  const 鍵 = String((体 && 体.鍵) || '');
  if (!IDの形.test(団体) || !IDの形.test(鍵)) return { 状態: 400, 中身: { error: '団体か鍵の形が違います' } };

  // 回数。通信元ごと（匿名の口座を作り替えても同じ通信元）と、団体ごと（通信元を替えて 1 つの団体を狙うのを遅らせる）
  const 通信元 = request.headers.get('CF-Connecting-IP') || '';
  const [通信元で, 団体で] = await Promise.all([
    道具.回数に収まるか({ sub: '通信元:' + 通信元 }, env.RATE_KOJIN),
    道具.回数に収まるか({ sub: `団体:${本人.aud}:${団体}` }, env.RATE_KOJIN_GROUP),
  ]);
  const 今 = 道具.今 || Date.now();
  const 残す = (結果) => {
    if (!env.KAIZEN_DB) return;
    const 書く = env.KAIZEN_DB.prepare('INSERT INTO kojin_tries (at, project, result) VALUES (?1, ?2, ?3)')
      .bind(今, String(本人.aud || ''), 結果)
      .run()
      .catch(() => {});
    if (道具.待たずに) 道具.待たずに(書く);
  };
  if (!通信元で || !団体で) {
    残す('試しすぎ');
    return { 状態: 429, 中身: { error: '試した回数が多すぎます。1 分ほど待ってからお試しください' } };
  }
  if (印を強いるか(env, 本人.aud) && 道具.印の様子 !== 'ok') {
    残す('印なし');
    return { 状態: 401, 中身: { error: 'この端末の確かめに失敗しました', 印: 'appcheck' } };
  }

  const 送る = 道具.送る || 時間つきfetch;
  let 証;
  try {
    証 = await サービスの証(鍵束, 本人.aud, { 送る, 今 });
  } catch (e) {
    console.warn('部員のログイン：届きませんでした', e && e.message);
    残す('届かない');
    return { 状態: 503, 中身: { error: 'いまは確かめられません。少し待ってからお試しください' } };
  }
  const 根 = `https://firestore.googleapis.com/v1/projects/${本人.aud}/databases/(default)/documents`;
  const 読む = async (道) => {
    const r = await 送る(根 + 道, { headers: { Authorization: 'Bearer ' + 証 } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('届かない ' + r.status);
    return r.json();
  };
  try {
    const [帳面, 逆引き, 設定] = await Promise.all([
      読む(`/group_accounts/${団体}`),
      読む(`/groups/${団体}/member_lookup/${encodeURIComponent(鍵)}`),
      // 控えを使わない。止めた直後に、同じ人がすぐ入り直せてしまう
      設定を読む(env, { 控えない: true, 待たずに: 道具.待たずに }),
    ]);
    const 答え = 入れてよいか({ 鍵, 帳面, 逆引き, 今 });
    if (答え !== '通す') {
      残す(答え);
      return { 状態: 200, 中身: { 結果: 答え } };
    }
    const memberId = 字(逆引き.fields.memberId);
    if (!IDの形.test(memberId)) {
      残す('見つからない');
      return { 状態: 200, 中身: { 結果: '見つからない' } };
    }
    if (団体を止めているか(設定, 団体, 'ログイン') || 部員を止めているか(設定, 団体, memberId, 'ログイン')) {
      残す('止めている');
      return { 状態: 200, 中身: { 結果: '止めている' } };
    }
    // 名簿にいるか（削除された人の逆引きが残っていても入れない）
    const 部員 = await 読む(`/groups/${団体}/members/${memberId}`);
    if (!部員) {
      残す('見つからない');
      return { 状態: 200, 中身: { 結果: '見つからない' } };
    }
    // 在籍しているか（卒業・退部にした人は入れない。2026-11-26 本人。決まりの isClaimedMember と同じ見方。src/zaiseki.mjs）。
    // アプリが「卒業したメンバーは…」「退部（退会）したメンバーは…」と出し分けられるよう、在籍の様子と団体の種類・呼び方を返す
    // （呼び方は学年の無い団体や自分で決める団体で「退会」になる。アプリの src/gakunen.js の 呼び方）。設定が読めなくても断る
    const 在籍 = 在籍の状態(部員.fields);
    if (在籍 !== '在籍') {
      残す('在籍していない');
      let 設定 = null;
      try {
        設定 = await 読む(`/groups/${団体}/config/app_settings`);
      } catch {
        設定 = null;
      }
      const 設定の欄 = (設定 && 設定.fields) || {};
      return {
        状態: 200,
        中身: {
          結果: '在籍していない',
          在籍,
          種類: 字(設定の欄.groupType),
          呼び方: 字(設定の欄.customWording),
        },
      };
    }
    // 招待リンクで入った人には、その人の本当の個人ID も証に添える（kojinId。2026-11-13 本人）。
    // 証の personalId は招待の鍵のままなので、アプリの「ログインに使った個人ID」が出ず、リンクが切れたあと
    // 自分で入り直せなかった。personalId は変えない（決まりが 4 桁の証の終わりを personalId で見る）。
    // 引けなくてもログインは通す
    let 本当のID = '';
    if (真偽(逆引き.fields['招待'])) {
      try {
        const 返り = await 送る(`${根}/groups/${団体}:runQuery`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + 証, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'member_lookup' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: 'memberId' },
                  op: 'EQUAL',
                  value: { stringValue: memberId },
                },
              },
              limit: 20,
            },
          }),
        });
        const 行たち = 返り.ok ? await 返り.json() : [];
        const 候補 = (Array.isArray(行たち) ? 行たち : [])
          .map((行) => 行 && 行.document)
          .filter((文書) => 文書 && 文書.fields && !真偽(文書.fields['招待']) && !真偽(文書.fields['消した']))
          .map((文書) =>
            decodeURIComponent(
              String(文書.name || '')
                .split('/')
                .pop()
            )
          )
          .filter((id) => 六字の形.test(id));
        本当のID = 候補[0] || '';
      } catch {
        本当のID = '';
      }
    }
    const 書いた = await 送る(`${根}/member_claims/${encodeURIComponent(本人.sub)}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + 証, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          groupId: { stringValue: 団体 },
          memberId: { stringValue: memberId },
          personalId: { stringValue: 鍵 },
          ...(本当のID ? { kojinId: { stringValue: 本当のID } } : {}),
          claimedAt: { timestampValue: new Date(今).toISOString() },
        },
      }),
    });
    if (!書いた.ok) throw new Error('書けない ' + 書いた.status);
    残す('入れた');
    return { 状態: 200, 中身: { 結果: '入れた', memberId, 名前: 字(部員.fields && 部員.fields.name) } };
  } catch (e) {
    console.warn('部員のログイン：届きませんでした', e && e.message);
    残す('届かない');
    return { 状態: 503, 中身: { error: 'いまは確かめられません。少し待ってからお試しください' } };
  }
}

/**
 * Firestore の文書をまとめて消す（1 回の :commit。無い文書を消しても誤りにならない）。1 件ずつ消すと、多いときに
 * 1 回の呼び出しで外へ出られる数（無料の枠は 50 回）を越えて途中で止まる（2027-01-01）
 * @param {string[]} 名たち 文書の名（projects/…/documents/…）
 */
export async function まとめて消す(送る, 企画, 頭, 名たち) {
  if (!名たち.length) return;
  const r = await 送る(
    `https://firestore.googleapis.com/v1/projects/${企画}/databases/(default)/documents:commit`,
    { method: 'POST', headers: 頭, body: JSON.stringify({ writes: 名たち.map((名) => ({ delete: 名 })) }) }
  );
  if (!r.ok) throw new Error('消せない ' + r.status);
}
