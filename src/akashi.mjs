/**
 * 個人ID を替えた人の、前の ID で入った所属の証を消す（POST /akashi。2026-12-06 本人「追い出す」）。
 *
 * ■ なぜ
 *   部員は匿名で入り、中継（/kojin）が所属の証（member_claims/{uid}）を書く。決まりは証と名簿の在籍だけを見るので、
 *   メンバーの編集で個人ID を替えても（漏れたときなど）、前の ID で入った端末は使い続けられた。証は持ち主にも消せない
 *   （決まり）ので、ここでサービスアカウントで消す。消された端末は団体の記録が読めなくなり、入り直しの窓が出る。
 *
 * ■ 受けるもの
 *   POST /akashi  Authorization: Bearer <ログインの証>  体: {"団体": "<groups の鍵>", "memberId": "<名簿の id>"}
 *   返す（200）: {"結果": "片付けた", "消した": <数>}
 *   ほかの状態: 400 形が違う・403 呼べない人・503 届かない
 *
 * ■ 消すもの
 *   その団体・その人の証のうち、今の逆引き表（groups/{団体}/member_lookup）で生きている鍵に当たらないものだけ。
 *   証の鍵は、招待で入った人は本当の個人ID（kojinId）、ほかは打った鍵（personalId）。招待の行は、期限が切れても「消した」印が
 *   付くまでは生きているとみなす（期限は新しく入るのを止めるだけ。前に入った人を、ID を替えていないのに追い出さない）。
 *   アプリは先に逆引き表を替えて（前の行は「消した」印）からここを呼ぶ。今の ID で入っている人は消さないので、
 *   誰かが替えずに呼んでも、正しく入っている端末は追い出されない
 *
 * ■ 呼べる人
 *   その団体のアカウント（確認の済んだメール）か、その団体に在籍している部員（/enchou と同じ）。逆引き表を替えられるのは
 *   決まりで持ち主と管理者モードの運営などに絞ってあるので、ここは広めでよい（消すのは合わない証だけ）
 */
import { 時間つきfetch } from './matsu.mjs';
import { サービスアカウントを選ぶ, サービスの証 } from './kojin.mjs';
import { 在籍しているか } from './zaiseki.mjs';

const IDの形 = /^[0-9A-Za-z_-]{1,64}$/;
const 字の欄 = (欄) => (欄 && typeof 欄.stringValue === 'string' ? 欄.stringValue : '');
const 真偽の欄 = (欄) => !!(欄 && 欄.booleanValue === true);

/** 体を読む（雲には触らない） */
export function 頼みを読む(体) {
  const 団体 = String((体 && 体.団体) || '');
  const memberId = String((体 && 体.memberId) || '');
  if (!IDの形.test(団体) || !IDの形.test(memberId)) return null;
  return { 団体, memberId };
}

/**
 * 逆引き表の行（{name, fields}）から、その人の今生きている鍵の集まり（雲には触らない）
 * @param {Array<{name: string, fields?: object}>} 行たち
 * @param {string} memberId
 */
export function 生きている鍵たち(行たち, memberId) {
  const 鍵たち = new Set();
  for (const 行 of 行たち || []) {
    const 欄 = (行 && 行.fields) || {};
    if (字の欄(欄.memberId) !== memberId || 真偽の欄(欄['消した'])) continue;
    鍵たち.add(decodeURIComponent(String(行.name || '').split('/').pop()));
  }
  return 鍵たち;
}

/** 証が古いか（今の鍵に当たらない）。招待で入った人は本当の個人ID で見る */
export function 古い証か(証の欄, 鍵たち) {
  const 欄 = 証の欄 || {};
  const 鍵 = 字の欄(欄.kojinId) || 字の欄(欄.personalId);
  return !鍵 || !鍵たち.has(鍵);
}

/**
 * @param {Request} request
 * @param {object} env FIREBASE_SA_KEYS
 * @param {object} 本人 確かめた証の中身（aud・sub・email・email_verified・firebase.sign_in_provider）
 * @param {{送る?: Function, 今?: number}} 道具
 */
export async function 古い証を消す(request, env, 本人, 道具 = {}) {
  const 鍵束 = サービスアカウントを選ぶ(env.FIREBASE_SA_KEYS, 本人.aud);
  if (!鍵束) return { 状態: 404, 中身: { error: 'この道は中継しません' } };
  if (request.method !== 'POST') return { 状態: 405, 中身: { error: 'POST で呼んでください' } };
  if (Number(request.headers.get('Content-Length') || 0) > 1024)
    return { 状態: 413, 中身: { error: '大きすぎます' } };
  let 頼み;
  try {
    頼み = 頼みを読む(JSON.parse((await request.text()).slice(0, 1024)));
  } catch {
    頼み = null;
  }
  if (!頼み) return { 状態: 400, 中身: { error: '形が違います' } };
  const { 団体, memberId } = 頼み;
  const 送る = 道具.送る || 時間つきfetch;
  const 今 = 道具.今 || Date.now();
  const 根 = `https://firestore.googleapis.com/v1/projects/${本人.aud}/databases/(default)/documents`;
  const 届かない = { 状態: 503, 中身: { error: 'いまは片付けられません。少し待ってからお試しください' } };

  let 証;
  try {
    証 = await サービスの証(鍵束, 本人.aud, { 送る, 今 });
  } catch (e) {
    console.warn('前の証の片付け：届きませんでした', e && e.message);
    return 届かない;
  }
  const 頭 = { Authorization: 'Bearer ' + 証, 'Content-Type': 'application/json' };
  const 文書を読む = async (道) => {
    const r = await 送る(`${根}/${道}`, { headers: 頭 });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('届かない ' + r.status);
    return (await r.json()).fields || {};
  };
  /** 問い合わせ（親の道・集まりの名・等しい欄の組）→ 文書の並び */
  const 問う = async (親, 集まり, 等しい) => {
    const 条件 = Object.entries(等しい).map(([欄, 値]) => ({
      fieldFilter: { field: { fieldPath: 欄 }, op: 'EQUAL', value: { stringValue: 値 } },
    }));
    const r = await 送る(`${根}${親 ? '/' + 親 : ''}:runQuery`, {
      method: 'POST',
      headers: 頭,
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 集まり }],
          where: 条件.length === 1 ? 条件[0] : { compositeFilter: { op: 'AND', filters: 条件 } },
          limit: 200,
        },
      }),
    });
    if (!r.ok) throw new Error('届かない ' + r.status);
    const 行たち = await r.json();
    return (Array.isArray(行たち) ? 行たち : []).map((行) => 行 && 行.document).filter(Boolean);
  };

  try {
    // 人：団体アカウントか、在籍している部員か（/enchou と同じ見方）
    const 帳面 = await 文書を読む(`group_accounts/${団体}`);
    if (!帳面 || 真偽の欄(帳面.stopped))
      return { 状態: 403, 中身: { error: 'この団体の証は片付けられません' } };
    const 匿名 = !!(本人.firebase && 本人.firebase.sign_in_provider === 'anonymous');
    let 通す = false;
    if (!匿名) {
      const メール = String(本人.email || '').toLowerCase();
      通す = !!メール && 本人.email_verified === true && メール === 字の欄(帳面.email).toLowerCase();
    } else {
      const 証の欄 = await 文書を読む(`member_claims/${encodeURIComponent(本人.sub)}`);
      const 自分 = 証の欄 && 字の欄(証の欄.groupId) === 団体 ? 字の欄(証の欄.memberId) : '';
      const 四桁で終わった = /^[0-9]{4}$/.test(字の欄((証の欄 || {}).personalId));
      if (自分 && !四桁で終わった && 真偽の欄(帳面.verified)) {
        const 名簿 = await 文書を読む(`groups/${団体}/members/${encodeURIComponent(自分)}`);
        通す = !!名簿 && 在籍しているか(名簿);
      }
    }
    if (!通す)
      return { 状態: 403, 中身: { error: '片付けられるのは、団体のアカウントと在籍しているメンバーだけです' } };

    const [行たち, 証たち] = await Promise.all([
      問う(`groups/${団体}`, 'member_lookup', { memberId }),
      問う('', 'member_claims', { groupId: 団体, memberId }),
    ]);
    const 鍵たち = 生きている鍵たち(行たち, memberId);
    const 消すもの = 証たち.filter((文書) => 古い証か(文書.fields, 鍵たち));
    for (const 文書 of 消すもの) {
      const r = await 送る(`https://firestore.googleapis.com/v1/${文書.name}`, { method: 'DELETE', headers: 頭 });
      if (!r.ok && r.status !== 404) throw new Error('消せない ' + r.status);
    }
    return { 状態: 200, 中身: { 結果: '片付けた', 消した: 消すもの.length } };
  } catch (e) {
    console.warn('前の証の片付け：届きませんでした', e && e.message);
    return 届かない;
  }
}
