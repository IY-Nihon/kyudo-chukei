/**
 * 運営者が決める設定（2026-12-23）。D1 の unei_settei に置き、配らずに変えられるようにする。
 *
 * ■ なぜ
 *   AI の順番・1 日の上限・止めたいとき・急ぎの知らせは、中継かアプリを配り直さないと変えられなかった。
 *   混んだ日や障害の日に、すぐ変えられない。
 *
 * ■ 約束
 *   読めない・表が無い・形が違う行は、無いものとして扱う（今までどおり動く）。ここから例外は出さない。
 *   いちど読めたあとに D1 が落ちたら、前に読めた設定を使い続ける（止めたものが勝手に動き出さない）。
 *
 * ■ 行（key → value は JSON）
 *   帯       { id, 文, 種: '困りごと'|'お知らせ', まで: ミリ秒|null }   アプリの上に出す 1 行。null は消すまで
 *   止め     { チャット, 写真, ライブ, 登録 … それぞれ {まで}|null }     止めているもの。チャット・写真は中継が断る。
 *            ライブ記録と新しい団体の登録は中継を通らないので、印を渡してアプリが止める（登録は firestore.rules も断る）。
 *            ライブに 切る: true が付いていれば、いま続いているライブも終わらせる
 *   お知らせ [{ id, at, 題, 点: [字] }]                                  アプリの「お知らせ」の窓に混ぜるもの
 *   順       { チャット: [模型]|null, 写真: [模型]|null }                 試す順。先頭から
 *   上限     { 人, 団体, 有料 }                                           1 日の回数（src/ichinichi.mjs）。有料はチャットだけ
 *   有料     { 使わない: true }                                           有料の鍵を使わない
 *   相手     { 団体: {団体ID: {AI: 時刻, ログイン: 時刻, 回数: {人, 団体, まで}}}, 人: {団体ID: {部員ID: {AI, ログイン}}} }
 *            選んで止めている団体と部員。AI … 上流へ送らず 503。ログイン … 部員のログイン（/kojin）を断り、AI も止める。
 *            回数 … その団体だけの 1 日の回数（無い方は「上限」のまま。まで が null なら消すまで）
 *   既定     中継が自分で書く（既定の値）。いつもの順と上限・鍵の本数を、設定する側から見えるように
 */
import { 上限を読む, 既定の一日の上限, 既定の有料の上限 } from './ichinichi.mjs';

/** 実体の中で控える長さ。変えてから効くまでの長さでもある */
const 控える長さ = 60 * 1000;
/** 読めなかったときは、早めにもう 1 度試す */
const 読めないときの長さ = 10 * 1000;
/** 既定の行を書き直すまでの長さ。配り替えの間、古い実体と新しい実体が書き合わないように */
const 既定を書く間 = 10 * 60 * 1000;
/** まとめて止められるもの */
const 止めるもの = ['チャット', '写真', 'ライブ', '登録'];
const 止めごとに = (手) => Object.fromEntries(止めるもの.map((何) => [何, 手(何)]));
/** アプリへ渡すお知らせの数 */
const 渡すお知らせ = 5;

const 何もない = () => ({
  帯: null,
  止め: 止めごとに(() => null),
  お知らせ: [],
  順: { チャット: null, 写真: null },
  上限: { 人: null, 団体: null, 有料: null },
  有料を使わない: false,
  相手: { 団体: {}, 人: {} },
});

let 控え = { 期限: 0, 設定: null };
let 既定を書いた = 0;
/** 検査で控えを空にする */
export function 設定の控えを忘れる() {
  控え = { 期限: 0, 設定: null };
  既定を書いた = 0;
}

const 並びにする = (字) => [
  ...new Set(
    String(字 || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  ),
];
const 数か = (x) => typeof x === 'number' && Number.isFinite(x);
const 字か = (x) => typeof x === 'string' && x.trim() !== '';
const 物か = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const 終わり = (x) => (数か(x) ? x : null);
/** 1 日の回数として使える数か */
const 回数か = (x) => Number.isInteger(x) && x >= 1 && x <= 100000;

/** wrangler.toml と秘密の鍵から、いつもの値。鍵は本数だけ */
export function 既定の値(env) {
  const 先頭 = String(env.MODEL_CHAIN_FIRST || '').trim();
  return {
    模型: 並びにする(env.ALLOWED_MODELS),
    チャット: 並びにする(env.MODEL_CHAIN_STREAM),
    写真: 並びにする(`${先頭},${env.MODEL_CHAIN || ''}`),
    人: 上限を読む(env.DAILY_PERSON, 既定の一日の上限.人),
    団体: 上限を読む(env.DAILY_GROUP, 既定の一日の上限.団体),
    鍵: 並びにする(`${env.GEMINI_API_KEY || ''},${env.GEMINI_API_KEYS || ''}`).length,
    有料: 並びにする(env.GEMINI_PAID_KEYS).length,
    有料の模型: 並びにする(env.PAID_MODELS),
    // 同時に聞く模型（src/douji.mjs。空なら 1 つずつ順に）と、そのとき最後に有料の鍵で聞く模型
    同時: { チャット: 並びにする(env.CHAT_DOUJI), 写真: 並びにする(env.SHASHIN_DOUJI) },
    最後の有料: {
      チャット: String(env.CHAT_PAID_MODEL || '').trim(),
      写真: String(env.SHASHIN_PAID_MODEL || '').trim(),
    },
    有料の上限: 上限を読む(env.CHAT_PAID_DAILY, 既定の有料の上限),
  };
}

/** 行を、使える形にする。だめなものは捨てる */
function 整える(行たち, env) {
  const 出 = 何もない();
  const 値 = {};
  const 時 = {};
  for (const 行 of 行たち) {
    try {
      値[行.key] = JSON.parse(行.value);
      時[行.key] = Number(行.at) || 0;
    } catch {
      // この行だけ無いものとする
    }
  }
  const { 帯, 止め, お知らせ, 順, 上限, 有料, 相手 } = 値;
  if (物か(帯) && 字か(帯.文))
    出.帯 = {
      id: String(帯.id ?? 時.帯),
      文: 帯.文.trim().slice(0, 200),
      種: 帯.種 === '困りごと' ? '困りごと' : 'お知らせ',
      まで: 終わり(帯.まで),
    };
  if (物か(止め))
    出.止め = 止めごとに((何) =>
      物か(止め[何])
        ? { まで: 終わり(止め[何].まで), ...(何 === 'ライブ' && 止め[何].切る === true && { 切る: true }) }
        : null
    );
  if (Array.isArray(お知らせ))
    出.お知らせ = お知らせ
      .filter((x) => 物か(x) && 数か(x.at) && 字か(x.題) && Array.isArray(x.点))
      .sort((a, b) => b.at - a.at)
      .slice(0, 渡すお知らせ)
      .map((x) => ({ id: String(x.id ?? x.at), at: x.at, 題: x.題, 点: x.点.filter(字か) }));
  if (物か(順)) {
    const 許す = 並びにする(env.ALLOWED_MODELS);
    for (const 何 of ['チャット', '写真']) {
      const 模型 = Array.isArray(順[何]) ? [...new Set(順[何])].filter((x) => 許す.includes(x)) : [];
      if (模型.length) 出.順[何] = { 模型, 時: 時.順 };
    }
  }
  if (物か(上限)) for (const 何 of ['人', '団体', '有料']) if (回数か(上限[何])) 出.上限[何] = 上限[何];
  出.有料を使わない = 物か(有料) && 有料.使わない === true;
  if (物か(相手)) for (const 何 of ['団体', '人']) if (物か(相手[何])) 出.相手[何] = 相手[何];
  return 出;
}

/** いつもの値が、置いてある行と違えば書く。設定する側は、これが無ければ「中継がまだ古い」と分かる */
function 既定を書く(env, 行たち, 今, 待たずに) {
  const 字 = JSON.stringify(既定の値(env));
  if (行たち.some((x) => x.key === '既定' && x.value === 字) || 今 - 既定を書いた < 既定を書く間) return;
  既定を書いた = 今;
  待たずに(
    env.KAIZEN_DB.prepare(
      "INSERT INTO unei_settei (key, value, at) VALUES ('既定', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, at = ?2"
    )
      .bind(字, 今)
      .run()
      .catch((e) => console.warn('既定の値を書けませんでした', e))
  );
}

/**
 * 運営者が決めた設定。決して投げない。実体の中で 60 秒控える
 * @param {any} env
 * @param {{今?: number, 待たずに?: (p: Promise<any>) => any, 控えない?: boolean}} [道具] 控えない … いま読み直す
 */
export async function 設定を読む(env, { 今 = Date.now(), 待たずに = (p) => p, 控えない = false } = {}) {
  if (控え.設定 && 控え.期限 > 今 && !控えない) return 控え.設定;
  try {
    const { results } = await env.KAIZEN_DB.prepare('SELECT key, value, at FROM unei_settei').all();
    控え = { 期限: 今 + 控える長さ, 設定: { 読めた: true, ...整える(results, env) } };
    既定を書く(env, results, 今, 待たずに);
  } catch (e) {
    console.warn('運営の設定を読めませんでした', e && e.message);
    控え = { 期限: 今 + 読めないときの長さ, 設定: { ...(控え.設定 || 何もない()), 読めた: false } };
  }
  return 控え.設定;
}

const まだか = (x, 今) => (x && (x.まで === null || x.まで > 今) ? x : null);

/** 止めているなら { まで }（ライブは、続いているものも終わらせるなら 切る: true も）。いなければ null */
export const 止めているか = (設定, 何, 今 = Date.now()) => まだか(設定.止め[何], 今);

// ── 選んで止めている相手。何 … 'AI'・'ログイン'（ログインを止めた相手は、AI も止まる） ──
const 当たるか = (x, 何) => !!(x?.[何] || x?.ログイン);
export const 団体を止めているか = (設定, 団体, 何) => 当たるか(設定.相手.団体[団体], 何);
export const 部員を止めているか = (設定, 団体, 部員, 何) => 当たるか(設定.相手.人[団体]?.[部員], 何);
/** 止めている部員が 1 人でもいる団体か */
export const 部員を選んでいるか = (設定, 団体) =>
  物か(設定.相手.人[団体]) && Object.keys(設定.相手.人[団体]).length > 0;

/** アプリへ渡す印（GET /shirase。だれでも読めるので、止めている相手は入れない）。今 … 中継の時計（端末の時計が狂っていても、終わりを正しく見られるように） */
export const 印を作る = (設定, 今 = Date.now()) => ({
  今,
  帯: まだか(設定.帯, 今),
  止め: 止めごとに((何) => 止めているか(設定, 何, 今)),
  お知らせ: 設定.お知らせ,
});

/** その団体だけの 1 日の回数。終わりを過ぎた・形の違うものは、無いものとする */
function 団体だけの回数({ 相手 }, 団体, 今) {
  const { 回数 } = 相手.団体[団体] ?? {};
  if (!物か(回数) || !まだか({ まで: 終わり(回数.まで) }, 今)) return {};
  return Object.fromEntries(['人', '団体'].filter((誰) => 回数か(回数[誰])).map((誰) => [誰, 回数[誰]]));
}

/** 上限と有料の鍵だけを、決めた値に差し替えた env（ほかは元のまま見える）。団体 … 呼んだ人の団体（確かめたもの） */
export function 効く環境(env, 設定, 団体 = '', 今 = Date.now()) {
  const { 有料を使わない } = 設定;
  const 上限 = { ...設定.上限, ...団体だけの回数(設定, 団体, 今) };
  const 替える = {
    ...(上限.人 && { DAILY_PERSON: 上限.人 }),
    ...(上限.団体 && { DAILY_GROUP: 上限.団体 }),
    ...(上限.有料 && { CHAT_PAID_DAILY: 上限.有料 }),
    ...(有料を使わない && { GEMINI_PAID_KEYS: '' }),
  };
  return Object.create(env, Object.getOwnPropertyDescriptors(替える));
}

/**
 * 止めているときの中身（503）。「運営の都合で止めています」は、アプリが混雑と見分ける目印。
 * 「締め切り」は、それを知らない前のアプリが待って送り直さない目印（混み合っています、と出る）
 */
export const 止めの中身 = ({ まで }) => ({
  error: {
    code: 503,
    status: 'UNAVAILABLE',
    message: '運営の都合で止めています（締め切り）',
    印: '止め',
    まで,
  },
});
