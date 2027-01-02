/**
 * Firestore を触る小さな道（/enchou・/akashi）の、受け付けと読みの共通の部分（2027-01-02 に 2 つの写しをまとめた）
 */
import { サービスアカウントを選ぶ } from './kojin.mjs';

/**
 * 頼みを受け付ける。断るなら { 断り }（状態と中身）、受けるなら { 鍵束, 頼み }
 * @param {Request} request
 * @param {object} env FIREBASE_SA_KEYS
 * @param {string} 企画 証の宛先（aud）
 * @param {(体: any) => any} 読む 体の形を確かめて頼みにする（形が違えば null）
 * @param {number} 大きさ 体のバイトの上限
 */
export async function 頼みを受ける(request, env, 企画, 読む, 大きさ) {
  const 断る = (状態, error) => ({ 断り: { 状態, 中身: { error } } });
  const 鍵束 = サービスアカウントを選ぶ(env.FIREBASE_SA_KEYS, 企画);
  if (!鍵束) return 断る(404, 'この道は中継しません');
  if (request.method !== 'POST') return 断る(405, 'POST で呼んでください');
  if (Number(request.headers.get('Content-Length') || 0) > 大きさ) return 断る(413, '大きすぎます');
  let 頼み = null;
  try {
    頼み = 読む(JSON.parse((await request.text()).slice(0, 大きさ)));
  } catch {
    // 読めない体は、形が違うのと同じに断る
  }
  return 頼み ? { 鍵束, 頼み } : 断る(400, '形が違います');
}

/** 文書を 1 つ読む口。欄（fields）を返す。無ければ null、届かなければ投げる */
export const 文書を読む口 = (根, 頭, 送る) => async (道) => {
  const r = await 送る(`${根}/${道}`, { headers: 頭 });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('届かない ' + r.status);
  return (await r.json()).fields || {};
};
