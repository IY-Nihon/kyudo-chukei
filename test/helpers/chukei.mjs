/**
 * 中継を丸ごと動かす場。本物の src/hontai.mjs の fetch・scheduled を、作った鍵で署名したログインの証・D1 の代わり・
 * 偽の Google で呼ぶ。設定は wrangler.toml の [vars]（本番の値）を使うので、並びや上限の書き違いも検査に掛かる。
 * ただし AI は順に聞く形にしておく。本番のチャットの、同時に聞く形は vars に 同時に聞く形 を渡す（写真は 写真も同時に聞く形）。
 *
 *   const 場 = await 中継を立てる({ vars, 移す, 上流 });
 *   const r = await 場.チャット();          … AI チャットの 1 回
 *   場.送った                               … Gemini へ送ったもの（{ 模型, 鍵, 種, 体 }）
 *   場.読んだ                               … Firestore へ聞いた道（文書の根から）
 *   await 場.待つ();                        … waitUntil に預けた書き込みが終わるまで
 */
import { readFileSync } from 'node:fs';
import 本体, { 枠切れを忘れる, 答えた模型を忘れる, 通す控えを忘れる } from '../../src/hontai.mjs';
import { 設定の控えを忘れる } from '../../src/unei.mjs';
import { D1を作る } from './d1.mjs';

const 企画 = 'kyudoscoremanager';
export const 出どころ = 'https://kyudoscoremanager.web.app';
/** wrangler.toml の本番の [vars] */
export const 本番の設定 = Object.fromEntries(
  readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8')
    .split(/^\[vars\]$/m)[1]
    .split(/^\[/m)[0]
    .matchAll(/^(\w+) = "(.*)"$/gm)
    .map((m) => [m[1], m[2]])
);
/** AI チャットの、2 つの模型に同時に聞く形（本番の値） */
export const 同時に聞く形 = {
  CHAT_DOUJI: 本番の設定.CHAT_DOUJI,
  CHAT_PAID_MODEL: 本番の設定.CHAT_PAID_MODEL,
};
/** 写真の読み取りの、2 つの模型に同時に聞く形（2026-12-24 は検証環境だけの値） */
export const 写真も同時に聞く形 = {
  SHASHIN_DOUJI: 'gemini-4-helium,gemini-3.6-flash',
  SHASHIN_PAID_MODEL: 'gemini-4-helium',
};

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
// 証の公開鍵は src の側で控えられるので、1 つのプロセスで 1 組だけ作る
const 組 = await crypto.subtle.generateKey(
  {
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  },
  true,
  ['sign', 'verify']
);
const 公開鍵 = {
  ...(await crypto.subtle.exportKey('jwk', 組.publicKey)),
  kid: 'a',
  alg: 'RS256',
  use: 'sig',
};
/** 部員（匿名の口座）の証に足すもの */
export const 匿名 = { firebase: { sign_in_provider: 'anonymous' } };
export async function 証を作る(人 = 'hito', 足す = {}) {
  const 秒 = Math.floor(Date.now() / 1000);
  const 字 = `${b64({ alg: 'RS256', kid: 'a', typ: 'JWT' })}.${b64({
    aud: 企画,
    iss: `https://securetoken.google.com/${企画}`,
    sub: 人,
    iat: 秒,
    exp: 秒 + 3600,
    ...足す,
  })}`;
  const 署名 = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', 組.privateKey, new TextEncoder().encode(字));
  return `${字}.${Buffer.from(署名).toString('base64url')}`;
}

/** Gemini の答え。流し読みなら SSE */
export const 答え = (種, 字 = 'はい') => {
  const 中 = JSON.stringify({ candidates: [{ content: { parts: [{ text: 字 }] } }] });
  return 種 === '流し読み'
    ? new Response(`data: ${中}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
    : new Response(中, { headers: { 'Content-Type': 'application/json' } });
};
/** Gemini の断り */
export const 断り = (状態, 文 = '') =>
  new Response(JSON.stringify({ error: { code: 状態, message: 文 } }), { status: 状態 });

/** 雲 … Firestore の代わり（道 → Response）・本人 … ログインの証に足すもの */
export async function 中継を立てる({
  vars = {},
  移す,
  上流 = ({ 種 }) => 答え(種),
  雲 = () => new Response('{}'),
  本人,
} = {}) {
  for (const f of [枠切れを忘れる, 答えた模型を忘れる, 通す控えを忘れる, 設定の控えを忘れる]) f();
  const D1 = D1を作る(移す);
  const 送った = [];
  const 読んだ = [];
  const 預けた = [];
  const env = {
    ...本番の設定,
    CHAT_DOUJI: '',
    CHAT_PAID_MODEL: '',
    SHASHIN_DOUJI: '',
    SHASHIN_PAID_MODEL: '',
    APPCHECK_MODE: 'log',
    GEMINI_API_KEYS: 'free1,free2,free3',
    GEMINI_PAID_KEYS: 'paid1',
    KAIZEN_DB: D1,
    ...vars,
  };
  globalThis.fetch = async (住所, init = {}) => {
    const url = new URL(String(住所));
    if (url.hostname === 'www.googleapis.com')
      return new Response(JSON.stringify({ keys: [公開鍵] }), {
        headers: { 'Cache-Control': 'max-age=3600' },
      });
    if (url.hostname === 'firestore.googleapis.com') {
      const 道 = decodeURIComponent(url.pathname.replace(/^.*\/documents/, ''));
      読んだ.push(道);
      return 雲(道);
    }
    if (url.hostname !== 'generativelanguage.googleapis.com') throw new Error('知らない所へ: ' + url);
    const m = url.pathname.match(/models\/([^:]+):(\w+)/);
    const 要求 = {
      模型: m ? m[1] : 'gemini-decision',
      種: !m ? '判定' : m[2] === 'streamGenerateContent' ? '流し読み' : '生成',
      鍵: new Headers(init.headers).get('x-goog-api-key'),
      体: typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body),
    };
    送った.push(要求);
    return 上流(要求, 送った.length);
  };
  const ctx = { waitUntil: (p) => 預けた.push(p) };
  const 証 = await 証を作る('hito', 本人);
  const 呼ぶ = (道, { 方法 = 'GET', 体, 頭 = {}, 証なし = false } = {}) =>
    本体.fetch(
      new Request('https://chukei.example' + 道, {
        method: 方法,
        headers: { Origin: 出どころ, ...(証なし ? {} : { Authorization: 'Bearer ' + 証 }), ...頭 },
        ...(体 === undefined ? {} : { body: typeof 体 === 'string' ? 体 : JSON.stringify(体) }),
      }),
      env,
      ctx
    );
  const 頼む = (模型, 種, 体, 頭) =>
    呼ぶ(
      `/v1beta/models/${模型}:${種 === '流し読み' ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
      {
        方法: 'POST',
        体,
        頭: { 'Content-Type': 'application/json', 'X-Kyudo-Group': 'g1', ...頭 },
      }
    );
  const 発言 = [{ role: 'user', parts: [{ text: 'こんにちは' }] }];
  return {
    env,
    D1,
    送った,
    読んだ,
    呼ぶ,
    チャット: ({ 模型 = 'gemini-3.6-flash', 頭 } = {}) =>
      頼む(模型, '流し読み', { systemInstruction: { parts: [{ text: '弓道' }] }, contents: 発言 }, 頭),
    写真: ({ 模型 = 'gemini-3.6-flash', 頭, 流して = false } = {}) =>
      頼む(
        模型,
        流して ? '流し読み' : '生成',
        { contents: 発言, generationConfig: { responseMimeType: 'application/json' } },
        頭
      ),
    判定: () =>
      呼ぶ('/v1beta/decisions', {
        方法: 'POST',
        頭: { 'Content-Type': 'application/json', 'X-Kyudo-Group': 'g1' },
        体: {
          model: 'gemini-decision-2',
          input: [{ type: 'text', text: 'x' }],
          questions: { k1: { type: 'yes_no', instructions: '？' } },
        },
      }),
    定時: (cron) => 本体.scheduled({ cron }, env, ctx),
    async 待つ() {
      while (預けた.length) await Promise.all(預けた.splice(0));
    },
    /** 運営者が決めた設定を 1 つ書く */
    決める(key, 値, at = Date.now()) {
      D1.生
        .prepare('INSERT OR REPLACE INTO unei_settei (key, value, at) VALUES (?, ?, ?)')
        .run(key, typeof 値 === 'string' ? 値 : JSON.stringify(値), at);
      設定の控えを忘れる();
    },
  };
}
