/**
 * 画面ごとの回数（POST /kaisu。2026-12-23）。どの画面が使われているかを、回数だけ数える。
 *
 * ■ 残すもの
 *   日・画面の名前・団体・回数だけ（D1 の gamen_kaisu）。だれが開いたか（uid・名前・通信元）は、送られてきても残さない。31 日で消す。
 * ■ 受け方
 *   アプリは裏に回るときに、たまった回数を navigator.sendBeacon で投げっぱなしにする。見出し（ログインの証）は付けられないので、
 *   誰でも呼べる道になる。そのぶん、出どころ・通信元ごとの回数（ここまでは src/hontai.mjs）・体の大きさ・名前の一覧・
 *   1 つの数・1 日に受ける回数で絞る。
 *   だめなものは黙って捨てる。数が少しずれても困らない（書き込みを使い切られるほうが困る）
 */
import { 枠の日 } from './ichinichi.mjs';

/** 登録のメールは、1 日の枠（米国太平洋時間の 0 時に戻る）を見るため。ほかは画面 */
const 登録のメール = '登録のメール';
export const 数える名前 = ['記録', '履歴', '分析', 'メンバー', '出欠', '設定', 'AI', 登録のメール];
/** 1 日に受ける回数。1 回で最大 9 行書くので、D1 の無料枠（1 日 10 万行の書き込み）の半分より少なく収まる */
export const 一日の受け付け = 5000;
export const 残す日数 = 31;
const 体の上限 = 1024;
const 一つの上限 = 200;
const 団体の形 = /^[0-9A-Za-z_-]{1,64}$/;

const 日本の日 = (今) => new Date(今 + 9 * 3600000).toISOString().slice(0, 10);

/** 体の字。上限を超えたら読むのをやめて空にする（誰でも呼べる道なので、大きな体をため込まない） */
async function 短い体(request) {
  const 字に = new TextDecoder();
  let 字 = '';
  let 長さ = 0;
  for await (const 塊 of request.body || []) {
    長さ += 塊.length;
    if (長さ > 体の上限) return '';
    字 += 字に.decode(塊, { stream: true });
  }
  return 字;
}

/** 体 → 書く行 [日, 画面, 団体, 回数]。だめなものは捨てる */
function 行にする(字, 今) {
  let 体;
  try {
    体 = JSON.parse(字);
  } catch {
    return [];
  }
  const 数 = (体 && 体.数) || {};
  const 団体 = typeof 体?.団体 === 'string' && 団体の形.test(体.団体) ? 体.団体 : '';
  return 数える名前.flatMap((名) => {
    const n = Object.hasOwn(数, 名) ? 数[名] : 0;
    if (!Number.isInteger(n) || n < 1) return [];
    if (名 === 登録のメール) return [[枠の日(今), 名, '', Math.min(n, 一つの上限)]];
    return 団体 ? [[日本の日(今), 名, 団体, Math.min(n, 一つの上限)]] : [];
  });
}

/** 数えて書く。だめなものは黙って捨てる（D1 の誤りは投げる） */
export async function 回数を受ける(request, env, 今 = Date.now()) {
  const 行たち = 行にする(await 短い体(request), 今);
  if (!行たち.length) return;
  // その日に受けた回数（画面も団体も空の行）。上限に届いていれば、足さずに何も返さない
  const 受けた = await env.KAIZEN_DB.prepare(
    `INSERT INTO gamen_kaisu (hi, gamen, dantai, n) VALUES (?1, '', '', 1)
     ON CONFLICT DO UPDATE SET n = n + 1 WHERE n < ?2 RETURNING n`
  )
    .bind(日本の日(今), 一日の受け付け)
    .first();
  if (!受けた) return;
  await env.KAIZEN_DB.prepare(
    `INSERT INTO gamen_kaisu (hi, gamen, dantai, n)
     SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]')
     FROM json_each(?1) WHERE true
     ON CONFLICT DO UPDATE SET n = n + excluded.n`
  )
    .bind(JSON.stringify(行たち))
    .run();
}

/** 毎日の片付け */
export const 古い回数を消す = (env, 今 = Date.now()) =>
  env.KAIZEN_DB.prepare('DELETE FROM gamen_kaisu WHERE hi < ?1')
    .bind(日本の日(今 - 残す日数 * 86400000))
    .run();
