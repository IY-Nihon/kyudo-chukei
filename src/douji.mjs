/**
 * AI チャットで、2 つの模型に同時に聞き、先に答え始めたほうを使う（2026-12-24 本人「うん」。まず検証環境だけ）。
 *
 * 前の道（上流へ送る）は 1 つずつ順に待つので、Google が混むと 15 秒＋15 秒＋…＋最後の 95 秒と足し算になり、1 往復が 100 秒を超えた。
 * 混んでいるときは 15 秒を過ぎてから答えることが多く、15 秒で切ると答えかけを捨てていた（notes の chat-osoi-1224.md）。
 * ここでは模型ごとの列を同時に走らせ、列の中では待ち続ける。全体で 全体の上限 を過ぎたら締め切りの 503 を返す。
 *
 * wrangler.toml の CHAT_DOUJI（, 区切り）に模型があるときだけ使う。無ければ前の道のまま。
 */

/** 答え始めるまで待つ長さの上限（全部の列を合わせて。ミリ秒） */
export const 全体の上限 = 60000;
/** 無料の鍵でこの長さまで答え始めなければ、有料の鍵でも聞く（ミリ秒。12/24 本人「最終は有料を使うようにする」）。
 *  無料の列も待ち続け、先に答え始めたほうを使う */
export const 有料までの間 = 30000;
/** 混み（503）で送り直す前に待つ長さ。最後の値を繰り返す */
export const 混みの間 = [1000, 2000, 4000, 8000];
/** 1 つの列で送る回数の上限（Workers の無料枠は 1 回の呼び出しで外へ 50 まで） */
export const 列の送る上限 = 12;
/** 有料の鍵で送る回数の上限（1 往復。混みの送り直しも 1 回と数える） */
export const 有料の送る上限 = 3;

/**
 * 1 分あたりの上限の 429 か（quotaId に PerMinute があり、PerDay が無い）。少し待てば戻る。
 * 鍵ごとに 1 日と 1 分の上限が混ざるので、1 分のものが 1 つでもあればそちらをアプリへ返す（アプリは待って送り直す）。
 * 前は最後に当たった鍵の返事を返し、待てば使えるのに「今日の利用上限」と出ることがあった（2026-12-24 本人「今直して」）
 */
export async function 分の上限か(返事) {
  if (!返事 || 返事.status !== 429) return false;
  const 文 = await 返事.clone().text().catch(() => '');
  return /PerMinute/i.test(文) && !/PerDay/i.test(文);
}

/**
 * @param {{候補:{模型:string,道:string}[], 鍵たち:string[], 始めの鍵:number,
 *   一回送る:(候補:any, 鍵:string, signal:AbortSignal)=>Promise<Response>, 送り直す訳:(r:any)=>Promise<string|null>,
 *   有料?:{候補:{模型:string,道:string}, 鍵たち:string[], 送ってよいか?:()=>Promise<boolean>}|null, 締め切りの返事:()=>Response, 断られた鍵?:(番:number, 返事:Response)=>void,
 *   待つ?:(ms:number)=>Promise<void>, 全体の上限?:number}} 注文
 *   一回送る は、流し読みなら最初の塊が来てから返す。
 *   有料 … 無料の鍵が全部だめ（枠切れ・断り・混み）のときと、有料までの間 を過ぎても答え始めないときに、有料の鍵で 1 つの模型に聞く
 *   送ってよいか … 有料の鍵で送るたびに先に聞く（1 日の上限。src/ichinichi.mjs）。だめなら無料の鍵の返事を返す
 *   （12/24 本人「最終は有料を使うようにする」。それまでは混みでは使わなかった）
 *   （12/24 本人「従量課金のAPIを使うときは一つでよくない？」）。どの鍵も 1 分の上限だけのとき（待てば無料で聞ける）と、頼みの形がおかしい 400・404 では使わない
 */
export async function 同時に送る(注文) {
  const { 候補, 鍵たち, 一回送る, 送り直す訳 } = 注文;
  const 待つ = 注文.待つ || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let 送った回数 = 0;
  let 混んだ = 0;
  let 決まった = false;
  let 時間切れ = false;
  let 形がだめ = false; // 400・404。有料で聞いても同じ
  const 止めたち = [...候補, null].map(() => new AbortController());
  const 捨てる = async (返事) => {
    if (返事 && 返事.body) await 返事.body.cancel().catch(() => {});
  };
  const 終わったか = () => 決まった || 時間切れ;
  const 断り = (x) => x.status === 403 || x.status === 401;

  const 列 = async (一つ, 順, 鍵たち, 有料か = false) => {
    // 列ごとに違う鍵から始める（同じ鍵の 1 分の枠を 2 つで食わない）
    let 番 = 有料か ? 0 : (注文.始めの鍵 + 順) % 鍵たち.length;
    // だめ（枠切れ・断り）だった鍵。同じ鍵を 2 度数えると、混んでいるだけの鍵が残っているのに「全部だめ」になり、
    // 有料の鍵で聞いてしまう（2026-12-24）
    const だめな鍵 = new Set();
    let 混み = 0;
    let 最後 = null;
    let 鍵切れ = false;
    for (let 回 = 0; 回 < (有料か ? 有料の送る上限 : 列の送る上限) && !終わったか(); 回++) {
      if (有料か && 注文.有料.送ってよいか && !(await 注文.有料.送ってよいか())) break;
      if (終わったか()) break;
      const 使った = 番;
      let 返事 = null;
      let 訳 = null;
      送った回数++;
      try {
        返事 = await 一回送る(一つ, 鍵たち[番], 止めたち[順].signal);
        // 中身の無い 200 は混みと同じに扱う
        訳 = 返事.空の流れ ? '混み' : await 送り直す訳(返事);
      } catch {
        // つながらなかった・打ち切った
        訳 = '混み';
      }
      if (終わったか()) {
        await 捨てる(返事);
        return null;
      }
      if (返事 && 返事.ok && !返事.空の流れ) {
        決まった = true;
        止めたち.forEach((x, i) => i !== 順 && x.abort());
        return { 返事, 使った: 有料か ? -1 : 使った, 使った模型: 一つ.模型, 有料: 有料か };
      }
      if (!有料か && 返事 && 訳 === '鍵' && 返事.status !== 429 && 注文.断られた鍵)
        注文.断られた鍵(使った, 返事.clone());
      // 枠切れ（429）のあとに断られる鍵（403）に当たっても、枠切れの返事を残す（使う人への案内が変わる）
      // 混み（503）のあとでも同じ（429 → 503 → 403 の順で「ログインしている人だけ」と出ていた。12/24）
      const 分 = await 分の上限か(返事);
      const 残す = 最後 && 返事 && ((!断り(最後.返事) && 断り(返事)) || (最後.分 && !分 && 訳));
      if (返事 && !返事.空の流れ && !残す) {
        await 捨てる(最後 && 最後.返事);
        最後 = { 返事, 使った, 使った模型: 一つ.模型, 混んだ: 混み, 分 };
      } else await 捨てる(返事);
      if (訳 === '鍵') {
        だめな鍵.add(使った);
        if (だめな鍵.size >= 鍵たち.length) {
          鍵切れ = true; // どの鍵もだめ
          break;
        }
      }
      do 番 = (番 + 1) % 鍵たち.length;
      while (だめな鍵.has(番));
      if (訳 === '鍵') continue;
      if (訳 === '混み') {
        混んだ++;
        await 待つ(混みの間[Math.min(混み++, 混みの間.length - 1)]);
      } else {
        形がだめ = true;
        break;
      } // 体がおかしい（400）・模型が無い（404）は送り直しても同じ
    }
    return 終わったか() ? null : { だめ: true, 鍵切れ, ...(最後 || {}) };
  };

  let 時計;
  const 締め切り = new Promise((r) => {
    時計 = setTimeout(() => {
      if (決まった) return;
      時間切れ = true;
      止めたち.forEach((x) => x.abort());
      r('締め切り');
    }, 注文.全体の上限 ?? 全体の上限);
  });
  // 答えた列が 1 つ出るか、全部の列がだめになるまで
  const 走らせる = (走り) =>
    new Promise((r) => {
      let 残り = 走り.length;
      const だめたち = [];
      走り.forEach((p, i) =>
        p.then((x) => {
          if (x && !x.だめ) return r(x);
          if (x) だめたち[i] = x;
          if (--残り === 0) r({ 全部だめ: だめたち.filter(Boolean) });
        })
      );
    });
  let 有料の時計;
  const 進める = async () => {
    const 無料の走り = 走らせる(候補.map((x, i) => 列(x, i, 鍵たち)));
    if (!注文.有料 || !注文.有料.鍵たち.length) return 無料の走り;
    const 有料で聞く = () => 走らせる([列(注文.有料.候補, 候補.length, 注文.有料.鍵たち, true)]);
    const 遅い = new Promise((r) => {
      有料の時計 = setTimeout(() => r('遅い'), 注文.有料までの間 ?? 有料までの間);
    });
    let 無料 = await Promise.race([無料の走り, 遅い]);
    let 有料;
    if (無料 === '遅い') {
      if (形がだめ) return 無料の走り;
      const 有料の走り = 有料で聞く();
      const 先 = await Promise.race([無料の走り, 有料の走り]);
      if (!先.全部だめ) return 先;
      [無料, 有料] = await Promise.all([無料の走り, 有料の走り]);
      if (!無料.全部だめ) return 無料;
    } else {
      if (!無料.全部だめ || 形がだめ || 終わったか()) return 無料;
      if (無料.全部だめ.some((x) => x.鍵切れ && x.分)) return 無料;
      有料 = await 有料で聞く();
    }
    return 有料.全部だめ ? { 全部だめ: [...有料.全部だめ, ...無料.全部だめ] } : 有料;
  };
  const 結果 = await Promise.race([進める(), 締め切り]);
  clearTimeout(時計);
  clearTimeout(有料の時計);
  const 数 = () => ({ 送った回数, 混んだ, 遅かった: 0 });
  if (結果 === '締め切り')
    return {
      返事: 注文.締め切りの返事(),
      使った: -1,
      使った模型: 候補[0].模型,
      ...数(),
      遅かった: 候補.length,
      締め切りを過ぎた: true,
    };
  if (!結果.全部だめ) return { ...結果, ...数() };
  // 全部だめ：混み（503 など）を先に返す（アプリは混みなら待って送り直す）。無ければ頼みの先頭の返事
  const だめ = 結果.全部だめ.filter((x) => x.返事);
  const 選んだ = だめ.find((x) => x.返事.status >= 500) || だめ.find((x) => x.分) || だめ.find((x) => x.返事.status === 429) || だめ.find((x) => !断り(x.返事)) || だめ[0];
  for (const x of だめ) if (x !== 選んだ) await 捨てる(x.返事);
  if (!選んだ) return { 返事: 注文.締め切りの返事(), 使った: -1, 使った模型: 候補[0].模型, ...数() };
  return { 返事: 選んだ.返事, 使った: 選んだ.使った, 使った模型: 選んだ.使った模型, ...数() };
}

/** 断られた鍵を書く（鍵・長い数字は伏せる）。書けなくても止めない */
export async function 断られた鍵を書く(env, 番, 返事, 今 = Date.now()) {
  if (!env || !env.KAIZEN_DB) return;
  const 文 = await 返事.text().catch(() => '');
  let 訳 = '';
  try {
    const 誤り = JSON.parse(文).error || {};
    訳 = `${誤り.status || ''} ${誤り.message || ''}`;
  } catch {
    訳 = '読めない返事';
  }
  訳 = 訳
    .replace(/AIza[\w-]+|api_key:[^\s'"]+/g, '（鍵）')
    .replace(/projects?\/[\w-]+/g, '（企画）')
    .replace(/\d{6,}/g, '（数字）')
    .slice(0, 200);
  await env.KAIZEN_DB.prepare(
    'INSERT OR REPLACE INTO kagi_kotowari (n, status, reason, at) VALUES (?1, ?2, ?3, ?4)'
  )
    .bind(番 + 1, 返事.status, 訳, 今)
    .run();
}
