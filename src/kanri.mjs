/**
 * 管理者の合言葉（POST /kanri。2026-11-14 本人：管理者モードを決まりで守る）。
 *
 * ■ なぜ
 *   前の管理者モードは画面の鍵だけで、団体の口座でログインした端末は決まり上なんでもできた。
 *   合言葉はここ（中継）だけが知り、合っていたら、その口座（uid）に期限つきの「管理者」の印を
 *   Firestore の admin_sessions/{団体}_{uid}_{ログインの時刻} に書く。決まり（firestore.rules の isGroupAdmin・memberAdmin）は、
 *   前から管理者モードの中にあった操作のうち決まりで見分けられるもの（招待リンク・役を決める・運営の人の直す・個人ID）を
 *   この印のある口座だけに通す（11/18 本人：合言葉で守る範囲は前の管理者モードのまま）。印は端末からは書けない（write: false）。
 *   印には、合言葉を入れた端末のログインの時刻（ID トークンの auth_time）も書き、決まりが今の証の auth_time と照らし合わせる。
 *   団体のアカウントは何台でも同じ口座で入れるので、口座だけだとほかの端末にも効いた（11/19 本人「端末ごとにする」）。
 *   auth_time は Google が署名した証の中の値なので、端末は書き換えられない。その端末で入り直すと時刻が変わり、印は効かなくなる
 *   置き場は端末（ログインの時刻）ごとに分ける：admin_sessions/{団体}_{uid}_{auth_time}（2026-12-11 本人「何台でも使えるように」）。
 *   前は {団体}_{uid} の 1 つだけで、同じ団体アカウントで 2 台が管理者モードに入ると、あとの端末が印を書き換え、先の端末は
 *   招待リンク・役を断られた。前の置き場の印は、ほかの端末（配る前に入った端末）のものかもしれないので、書くときに消さない。
 *   出るときは、ログインの時刻がこの端末と同じときだけ消す（決まりは移るあいだ前の置き場も通す。切れたら下の片付けで消える）。
 *   切れた印は、書くときにその口座の分を片付ける（入り直すたびに置き場が増えるため）
 *
 * ■ App Check
 *   その人の証で Firestore を読むときは、端末の App Check の印（X-Firebase-AppCheck）を添える。本番は Firestore で
 *   App Check を強いているので、印の無い読みは断られ、持ち主も「持ち主でない」になる（11/19 の見直しで気づいた。hontai.mjs の
 *   通してよい人か と同じ。11/13）
 *
 * ■ 合言葉の置き場
 *   D1 の kanri（鍵 → 値）に、塩つきの PBKDF2-SHA256（1 万回）だけを置く。端末にも Firestore にも置かない
 *   （団体の端末から読めると、手元で総当たりされる）。回数は控えに一緒に残す（合言葉ごとに、作ったときの回数で照合する）。
 *   1 万回にしたのは、中継が Workers の無料枠（1 回の CPU 10ms）で動くため（11/19 の見直し。10 万回は手元の PC で 1 回 10.5ms、
 *   変えるは照合と作り直しで 2 回まわすので 21ms になり、本番では打ち切られる恐れがあった）。外から試す回数は、
 *   まちがい 5 回で 15 分止める・1 人 1 分 10 回で抑える（ハッシュは中継の外に出ない）
 *
 * ■ 受けるもの
 *   POST /kanri  Authorization: Bearer <団体の口座の証>  体: {"団体": "...", "操作": ..., ...}
 *     様子   … {合言葉あり}
 *     作る   {新しい}            … まだ無いときだけ。入り直した直後（5 分以内）の証が要る。作ったら印も書く
 *     入る   {合言葉}            … 合えば印を書く。{期限}
 *     変える {新しい, 今の?}      … 今の合言葉が合うか、入り直した直後の証（忘れたとき）
 *     出る                        … 印を消す
 *   返す: 200 {結果: ...}。400 形・403 持ち主でない・429 試しすぎ・503 届かない。鍵が無ければ 404
 *
 * ■ 試しすぎ
 *   団体ごとに、まちがいを数える。5 回まちがえると 15 分止める（合えば数を戻す）。
 *
 * ■ 運営の役の人（2026-11-19 本人「求める」）
 *   個人ログインの人も、役に合言葉の要る部品（直す・メンバー）があれば、様子・入る・出る を使える（作る・変えるは
 *   団体の持ち主だけ）。役は呼んだ人の証で読む（自分の所属の証・名簿・config/roles。決まりが通すものだけ）。
 *   使うときは決まり（firestore.rules の memberAdmin）がもう一度、部品と印を見る。
 */

import { サービスアカウントを選ぶ, サービスの証 } from './kojin.mjs';

const IDの形 = /^[0-9A-Za-z_-]{1,64}$/;
/** 合言葉の長さ（字） */
export const 合言葉の長さ = { 短い: 6, 長い: 64 };
/** 印の長さ（12 時間） */
export const 印の長さ = 12 * 60 * 60 * 1000;
/** 何回まちがえたら止めるか・何分止めるか */
export const まちがいの上限 = 5;
export const 止める長さ = 15 * 60 * 1000;
/** 入り直した直後とみなす長さ（作る・忘れたときの作り直し） */
export const 入り直しの長さ = 5 * 60 * 1000;
/** PBKDF2 の回数（上の「合言葉の置き場」。手元の PC で 1 回 1.2ms） */
export const 回数 = 10000;

/** 最初の 4 つの役の部品（app の src/yaku.js・firestore.rules の presetParts と同じ） */
export const 最初の役の部品 = {
  jibun: ['付ける'],
  zenin: ['全員を見る', '付ける'],
  miru: ['全員を見る'],
  unei: ['全員を見る', '付ける', '直す', '消す', 'メンバー', '出欠', '設定'],
};
/** 管理者の合言葉が要る操作の部品（app の src/yaku.js の 操作 で 合言葉 のもの） */
export const 合言葉の要る部品 = ['直す', 'メンバー'];

const 字の欄 = (欄) => (欄 && typeof 欄.stringValue === 'string' ? 欄.stringValue : '');
const 地図の欄 = (欄) => (欄 && 欄.mapValue && 欄.mapValue.fields) || {};
const 一覧の欄 = (欄) =>
  欄 && 欄.arrayValue ? (Array.isArray(欄.arrayValue.values) ? 欄.arrayValue.values.map(字の欄) : []) : null;

/**
 * config/roles の欄（REST の fields）から、そのメンバーの役の部品。決まりの memberParts と同じ読み方
 * （割り当てが無い・消した役の人は 部員（自分））
 */
export function 役の部品(欄, memberId) {
  const 割り当て = 地図の欄(欄 && 欄['割り当て']);
  const 役id = 字の欄(割り当て[memberId]) || 'jibun';
  const 役 = 地図の欄(欄 && 欄['役']);
  const 部品 = 役[役id] ? 一覧の欄(地図の欄(役[役id])['部品']) : null;
  return 部品 || 最初の役の部品[役id] || 最初の役の部品.jibun;
}

const b64 = (バイト) => btoa(String.fromCharCode(...new Uint8Array(バイト)));
const b64をバイトに = (字) => Uint8Array.from(atob(字), (c) => c.charCodeAt(0));

/** 合言葉から、塩つきのハッシュを作る */
export async function 合言葉をハッシュに(合言葉, 塩 = crypto.getRandomValues(new Uint8Array(16)), 回 = 回数) {
  const 元 = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(合言葉).normalize('NFC')),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const 出 = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: 塩, iterations: 回 },
    元,
    256
  );
  return { 塩: b64(塩), ハッシュ: b64(出), 回 };
}

/** 合言葉が控えと合うか（字の比べは長さをそろえて最後まで比べる） */
export async function 合言葉が合うか(合言葉, 控え) {
  if (!控え || !控え.塩 || !控え.ハッシュ) return false;
  const 作った = await 合言葉をハッシュに(合言葉, b64をバイトに(控え.塩), 控え.回 || 回数);
  const 甲 = 作った.ハッシュ;
  const 乙 = 控え.ハッシュ;
  let 違い = 甲.length ^ 乙.length;
  for (let i = 0; i < Math.max(甲.length, 乙.length); i++)
    違い |= (甲.charCodeAt(i) || 0) ^ (乙.charCodeAt(i) || 0);
  return 違い === 0;
}

/** 合言葉の形（長さ・空白だけでない） */
export function 合言葉の形か(字) {
  const 文 = String(字 ?? '');
  const 長さ = [...文].length;
  return 長さ >= 合言葉の長さ.短い && 長さ <= 合言葉の長さ.長い && 文.trim().length > 0;
}

/** D1 の kanri（鍵 → 値の JSON）を読み書きする置き場 */
export function D1の置き場(db) {
  return {
    async 読む(鍵) {
      const 行 = await db.prepare('SELECT value FROM kanri WHERE key = ?1').bind(鍵).first();
      return 行 ? JSON.parse(行.value) : null;
    },
    async 書く(鍵, 値, 今 = Date.now()) {
      await db
        .prepare(
          'INSERT INTO kanri (key, value, at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, at = ?3'
        )
        .bind(鍵, JSON.stringify(値), 今)
        .run();
    },
    /** まだ無いときだけ書く（作る の同時呼び出しで上書きしない） */
    async 無ければ書く(鍵, 値, 今 = Date.now()) {
      const 結果 = await db
        .prepare('INSERT INTO kanri (key, value, at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO NOTHING')
        .bind(鍵, JSON.stringify(値), 今)
        .run();
      return ((結果 && 結果.meta && 結果.meta.changes) || 0) > 0;
    },
    /** 上限に達した失敗の停止時刻を書く（すでにリセット済み・より新しい更新があれば上書きしない） */
    async 止めるを書く(鍵, 止める時刻, 今 = Date.now()) {
      await db
        .prepare(
          "UPDATE kanri SET value = json_object('数', 0, '止める', ?2), at = ?3 " +
            'WHERE key = ?1 AND at <= ?3 ' +
            "AND COALESCE(json_extract(value, '$.数'), 0) >= ?4 " +
            "AND COALESCE(json_extract(value, '$.止める'), 0) < ?2"
        )
        .bind(鍵, 止める時刻, 今, まちがいの上限)
        .run();
    },
    /**
     * まちがいの数を 1 つ足して、足したあとの {数, 止める} を返す（1 回の書き込み。2026-11-28：読んでから書くと、
     * 同時に試されたときに数え漏れて 5 回で止まらなかった）
     */
    async 一つ足す(鍵, 今 = Date.now()) {
      const 行 = await db
        .prepare(
          "INSERT INTO kanri (key, value, at) VALUES (?1, json_object('数', 1, '止める', 0), ?2) " +
            'ON CONFLICT(key) DO UPDATE SET value = CASE ' +
            "WHEN COALESCE(json_extract(value, '$.止める'), 0) > ?2 THEN value " +
            "WHEN COALESCE(json_extract(value, '$.止める'), 0) > 0 THEN json_object('数', 1, '止める', 0) " +
            "WHEN COALESCE(json_extract(value, '$.数'), 0) >= ?3 THEN json_object('数', 0, '止める', ?2 + ?4) " +
            "ELSE json_object('数', COALESCE(json_extract(value, '$.数'), 0) + 1, '止める', 0) END, at = ?2 " +
            'RETURNING value'
        )
        .bind(鍵, 今, まちがいの上限, 止める長さ)
        .first();
      return 行 ? JSON.parse(行.value) : { 数: 1, 止める: 0 };
    },
  };
}

/**
 * POST /kanri を受ける。
 * @param {Request} request
 * @param {object} env FIREBASE_SA_KEYS・KAIZEN_DB
 * @param {{sub: string, aud: string, email?: string, auth_time?: number, firebase?: object}} 本人
 * @param {string} 証 呼んだ人のログインの証（持ち主かを、その人の証で private を読めるかで確かめる）
 * @param {{送る?: Function, 今?: number, 置き場?: {読む: Function, 書く: Function}, 印?: string}} 道具
 *   印 … 端末の App Check の印（その人の証で読むときに添える）
 */
export async function 管理者を確かめる(request, env, 本人, 証, 道具 = {}) {
  const 鍵束 = サービスアカウントを選ぶ(env.FIREBASE_SA_KEYS, 本人.aud);
  if (!鍵束) return { 状態: 404, 中身: { error: 'この道は中継しません' } };
  if (request.method !== 'POST') return { 状態: 405, 中身: { error: 'POST で呼んでください' } };
  if (Number(request.headers.get('Content-Length') || 0) > 2048)
    return { 状態: 413, 中身: { error: '大きすぎます' } };
  let 体;
  try {
    体 = JSON.parse((await request.text()).slice(0, 2048));
  } catch {
    return { 状態: 400, 中身: { error: 'JSON として読めません' } };
  }
  const 団体 = String((体 && 体.団体) || '');
  const 操作 = String((体 && 体.操作) || '');
  if (!IDの形.test(団体) || !['様子', '作る', '入る', '変える', '出る'].includes(操作))
    return { 状態: 400, 中身: { error: '団体か操作の形が違います' } };
  const 今 = 道具.今 || Date.now();
  const 送る = 道具.送る || fetch;
  const 置き場 = 道具.置き場 || (env.KAIZEN_DB ? D1の置き場(env.KAIZEN_DB) : null);
  if (!置き場) return { 状態: 503, 中身: { error: 'いまは確かめられません' } };
  const 根 = `https://firestore.googleapis.com/v1/projects/${本人.aud}/databases/(default)/documents`;

  // 持ち主か：その人の証で、団体の private（持ち主だけが読める）を読めるか。文書が無くても読むのを許されれば 404。
  // 持ち主でなければ、運営の役の人か（所属の証・名簿・役をその人の証で読む）。どちらでもなければ断る
  const 呼んだ人の証 = {
    headers: { Authorization: 'Bearer ' + 証, ...(道具.印 ? { 'X-Firebase-AppCheck': 道具.印 } : {}) },
  };
  const 届かない = () => {
    throw new Error('届かない');
  };
  const 読む = async (道) => {
    const r = await 送る(`${根}/${道}`, 呼んだ人の証);
    if (r.status >= 500 || r.status === 429) 届かない();
    return r;
  };
  let 持ち主;
  try {
    const r = await 読む(`group_accounts/${団体}/private/_kanri`);
    持ち主 = r.ok || r.status === 404;
    if (!持ち主) {
      const 証の文書 = await 読む(`member_claims/${encodeURIComponent(本人.sub)}`);
      const 証の欄 = 証の文書.ok ? (await 証の文書.json()).fields || {} : {};
      const memberId = 字の欄(証の欄.memberId);
      let 運営 = false;
      if (字の欄(証の欄.groupId) === 団体 && memberId) {
        // 名簿にいるか（退部した人の証は通さない。決まりの isClaimedMember と同じ）。読めなければ所属の証が効いていない
        const 名簿 = await 読む(`groups/${団体}/members/${encodeURIComponent(memberId)}`);
        if (名簿.ok) {
          const 役の文書 = await 読む(`groups/${団体}/config/roles`);
          if (!(役の文書.ok || 役の文書.status === 404)) 届かない();
          const 欄 = 役の文書.ok ? (await 役の文書.json()).fields || {} : {};
          運営 = 役の部品(欄, memberId).some((部品) => 合言葉の要る部品.includes(部品));
        }
      }
      if (!運営) return { 状態: 403, 中身: { error: '団体の持ち主と、合言葉の要る役の人だけが使えます' } };
      // 合言葉を作る・変えるのは団体の持ち主だけ（11/13 本人：パスワードまわりは団体の口座だけ）
      if (操作 === '作る' || 操作 === '変える')
        return { 状態: 403, 中身: { error: '合言葉を作る・変えるのは団体のアカウントだけです' } };
    }
  } catch {
    return { 状態: 503, 中身: { error: 'いまは確かめられません。少し待ってからお試しください' } };
  }

  const 合言葉の鍵 = `合言葉|${本人.aud}|${団体}`;
  const まちがいの鍵 = `まちがい|${本人.aud}|${団体}`;
  const 入り直した直後 = Number.isFinite(本人.auth_time) && 今 - 本人.auth_time * 1000 <= 入り直しの長さ;

  let SAの証;
  const ログインの時刻 = Number.isFinite(本人.auth_time) ? Math.floor(本人.auth_time) : 0;
  /** 前の置き場（口座ごとに 1 つ。12/11 まで） */
  const 前の印の道 = `${根}/admin_sessions/${団体}_${encodeURIComponent(本人.sub)}`;
  /** この端末の印の置き場（決まりの hasAdminSession が同じ名前を組み立てる） */
  const 印の道 = `${前の印の道}_${ログインの時刻}`;
  const 消す = async (道) => {
    const r = await 送る(道, { method: 'DELETE', headers: { Authorization: 'Bearer ' + SAの証 } });
    if (!(r.ok || r.status === 404)) throw new Error('消せない ' + r.status);
  };
  /** この口座の切れた印を片付ける。片付けられなくても印を書くのは止めない */
  const 切れた印を片付ける = async () => {
    try {
      const r = await 送る(`${根}:runQuery`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + SAの証, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'admin_sessions' }],
            where: {
              fieldFilter: { field: { fieldPath: 'uid' }, op: 'EQUAL', value: { stringValue: 本人.sub } },
            },
            limit: 50,
          },
        }),
      });
      if (!r.ok) return;
      for (const 行 of await r.json()) {
        const 文書 = 行 && 行.document;
        const 期限 =
          文書 && 文書.fields && 文書.fields.expiresAt && Date.parse(文書.fields.expiresAt.timestampValue);
        if (文書 && !(期限 > 今)) await 消す(`https://firestore.googleapis.com/v1/${文書.name}`);
      }
    } catch {
      // 片付けは次に書くときにまた試す
    }
  };
  const 印を書く = async () => {
    SAの証 = SAの証 || (await サービスの証(鍵束, 本人.aud, { 送る, 今 }));
    const 期限 = 今 + 印の長さ;
    const 書いた = await 送る(印の道, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + SAの証, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          groupId: { stringValue: 団体 },
          uid: { stringValue: 本人.sub },
          expiresAt: { timestampValue: new Date(期限).toISOString() },
          // この端末のログインの時刻（決まりが今の証と照らし合わせる。無い・数でない証は 0 で、決まりに合わない）
          authTime: { integerValue: String(ログインの時刻) },
        },
      }),
    });
    if (!書いた.ok) throw new Error('書けない ' + 書いた.status);
    await 切れた印を片付ける();
    return 期限;
  };
  /** この端末の印を消す（ほかの端末の印は残す） */
  const 印を消す = async () => {
    SAの証 = SAの証 || (await サービスの証(鍵束, 本人.aud, { 送る, 今 }));
    await 消す(印の道);
    // 前の置き場の印（配る前にこの端末で入ったもの）も消す。ほかの端末のものは残す
    const 前 = await 送る(前の印の道, { headers: { Authorization: 'Bearer ' + SAの証 } });
    if (前.ok) {
      const 欄 = (await 前.json()).fields || {};
      if (欄.authTime && 欄.authTime.integerValue === String(ログインの時刻)) await 消す(前の印の道);
    }
  };

  try {
    const 控え = await 置き場.読む(合言葉の鍵);
    const まちがい = (await 置き場.読む(まちがいの鍵)) || { 数: 0, 止める: 0 };
    const 止まっている = まちがい.止める > 今;
    // 合言葉を確かめる（数える）。止まっているときは確かめずに断る。
    // 確かめる前に 1 回ぶんを数えておく（2026-11-28 の点検：同時に何本も試されると、読んでから書く形では数え漏れた）。
    // 上限を超えて数えられた試しは、確かめずに止まっている扱いにする。合えば 0 に戻す
    let 数えた数 = まちがい.数 + 1;
    let 止める時刻 = まちがい.止める;
    const 確かめる = async (字) => {
      if (止まっている) return '止まっている';
      const 数えた = 置き場.一つ足す
        ? await 置き場.一つ足す(まちがいの鍵, 今)
        : (await 置き場.書く(まちがいの鍵, { 数: まちがい.数 + 1, 止める: 0 }),
          { 数: まちがい.数 + 1, 止める: 0 });
      数えた数 = Number(数えた.数) || 0;
      if (Number(数えた.止める) > 今) {
        止める時刻 = Number(数えた.止める);
        return '止まっている';
      }
      if (数えた数 > まちがいの上限) {
        止める時刻 = 今 + 止める長さ;
        if (置き場.止めるを書く) await 置き場.止めるを書く(まちがいの鍵, 止める時刻, 今);
        else await 置き場.書く(まちがいの鍵, { 数: 0, 止める: 止める時刻 }, 今);
        return '止まっている';
      }
      if (await 合言葉が合うか(字, 控え)) {
        await 置き場.書く(まちがいの鍵, { 数: 0, 止める: 0 }, 今);
        return '合う';
      }
      if (数えた数 >= まちがいの上限) {
        if (置き場.止めるを書く) await 置き場.止めるを書く(まちがいの鍵, 今 + 止める長さ, 今);
        else await 置き場.書く(まちがいの鍵, { 数: 0, 止める: 今 + 止める長さ }, 今);
        return '止めた';
      }
      return '違う';
    };
    const 止めた答え = (止める) => ({
      状態: 429,
      中身: {
        error: `まちがいが続いたので、${Math.ceil((止める - 今) / 60000)} 分ほど待ってください`,
        止める,
      },
    });

    if (操作 === '様子') return { 状態: 200, 中身: { 結果: '様子', 合言葉あり: !!控え } };

    if (操作 === '出る') {
      await 印を消す();
      return { 状態: 200, 中身: { 結果: '出た' } };
    }

    if (操作 === '作る') {
      if (控え) return { 状態: 200, 中身: { 結果: 'もうある' } };
      if (!入り直した直後) return { 状態: 200, 中身: { 結果: '入り直しが要る' } };
      if (!合言葉の形か(体.新しい)) return { 状態: 400, 中身: { error: '合言葉は 6〜64 字にしてください' } };
      const ハッシュ = await 合言葉をハッシュに(体.新しい);
      if (置き場.無ければ書く) {
        const 書いた = await 置き場.無ければ書く(合言葉の鍵, ハッシュ, 今);
        if (!書いた) return { 状態: 200, 中身: { 結果: 'もうある' } };
      } else {
        await 置き場.書く(合言葉の鍵, ハッシュ, 今);
      }
      const 期限 = await 印を書く();
      return { 状態: 200, 中身: { 結果: '作った', 期限 } };
    }

    if (操作 === '入る') {
      if (!控え) return { 状態: 200, 中身: { 結果: 'まだ無い' } };
      const 答え = await 確かめる(String(体.合言葉 ?? ''));
      if (答え === '止まっている') return 止めた答え(Math.max(止める時刻, 今 + 60000));
      if (答え === '止めた') return 止めた答え(今 + 止める長さ);
      if (答え === '違う') return { 状態: 200, 中身: { 結果: '違う', 残り: まちがいの上限 - 数えた数 } };
      const 期限 = await 印を書く();
      return { 状態: 200, 中身: { 結果: '入れた', 期限 } };
    }

    // 変える
    if (!合言葉の形か(体.新しい)) return { 状態: 400, 中身: { error: '合言葉は 6〜64 字にしてください' } };
    if (!入り直した直後) {
      if (!控え) return { 状態: 200, 中身: { 結果: '入り直しが要る' } };
      const 答え = await 確かめる(String(体.今の ?? ''));
      if (答え === '止まっている') return 止めた答え(Math.max(止める時刻, 今 + 60000));
      if (答え === '止めた') return 止めた答え(今 + 止める長さ);
      if (答え === '違う') return { 状態: 200, 中身: { 結果: '違う', 残り: まちがいの上限 - 数えた数 } };
    }
    await 置き場.書く(合言葉の鍵, await 合言葉をハッシュに(体.新しい), 今);
    await 置き場.書く(まちがいの鍵, { 数: 0, 止める: 0 }, 今);
    const 期限 = await 印を書く();
    return { 状態: 200, 中身: { 結果: '変えた', 期限 } };
  } catch {
    return { 状態: 503, 中身: { error: 'いまは確かめられません。少し待ってからお試しください' } };
  }
}
